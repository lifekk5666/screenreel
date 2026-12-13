"""Playwright exploration tools (async).

LangGraph executes tools off the main thread when they are sync, and Playwright's
sync API cannot cross threads (greenlet error). So exploration uses the async API
and async tools, which all run on the same event loop.

Selectors mirror Screenplay's vocabulary (text=, role=…[name=…], label=,
placeholder=, testid=), so exploration maps 1:1 onto the recording scenario.
"""
from __future__ import annotations

import json
import re

from langchain_core.tools import tool
from playwright.async_api import async_playwright

# Trailing counters: "Issues (633)", "Star 490k (490k)", "Pull requests 12".
# Peel repeatedly so both the visible count and the parenthesized echo come off.
_COUNTER_RE = re.compile(r"\s*(\(?\s*[\d.,]+\s*[kKmM]?\s*\)?)$")


def _stable_name(name):
    """Drop trailing counters so the selector survives the number changing."""
    stripped = name.strip()
    prev = None
    while stripped and stripped != prev:
        prev = stripped
        stripped = _COUNTER_RE.sub("", stripped).strip()
    return stripped if stripped and stripped != name.strip() else None


_INTERACTIVE_JS = r"""
() => {
  // Accessible name, approximated the way the recording driver resolves role targets:
  // aria-label / aria-labelledby first, else the subtree's text with aria-hidden="true"
  // subtrees excluded. GitHub's tab counters, for example, render the visible number in
  // an aria-hidden span and a visually-hidden "(633)" that *is* part of the name --
  // innerText would read "Issues 633 (633)" while getByRole matches "Issues (633)".
  const accName = (el) => {
    const label = el.getAttribute('aria-label');
    if (label && label.trim()) return label;
    const by = el.getAttribute('aria-labelledby');
    if (by) {
      const t = by.split(/\s+/).map((id) => document.getElementById(id)?.textContent || '').join(' ');
      if (t.trim()) return t;
    }
    const walk = (node) => {
      let out = '';
      for (const child of node.childNodes) {
        if (child.nodeType === 3) { out += child.textContent; continue; }
        if (child.nodeType !== 1) continue;
        if (child.getAttribute('aria-hidden') === 'true') continue;
        const cs = getComputedStyle(child);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        out += walk(child);
      }
      return out;
    };
    return walk(el);
  };
  const sel = 'a[href],button,input,textarea,select,[role=button],[role=link],[role=textbox],[role=checkbox],[role=tab],[role=menuitem],[contenteditable=true]';
  // "Visible" has to mean visible to a viewer, not merely present in the layout. GitHub, for
  // one, ships its heading anchor links ("Permalink: ...") as fully transparent elements that
  // only appear on hover: they have a real 28x28 box, so an offsetWidth check passes them, but
  // nothing is painted. Offering one of those as a target produced a spotlight hole over empty
  // page -- the recording was correct and the annotation pointed at nothing.
  const isVisible = (el) => {
    if (!(el.offsetWidth || el.offsetHeight || el.getClientRects().length)) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    // Any ancestor with zero opacity hides the subtree regardless of the element's own style.
    for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      if (Number(cs.opacity) < 0.15) return false;
      // clip / clip-path collapsing the box to a sliver (skip-link and icon-sprite patterns).
      if (/rect\(0(px)?[, ]+0(px)?[, ]+0(px)?[, ]+0(px)?\)/.test(cs.clip || '')) return false;
    }
    // A transparent element that clips its own children paints nothing.
    if (getComputedStyle(el).color === 'rgba(0, 0, 0, 0)' && !el.querySelector('img,svg')) return false;
    return true;
  };
  const out = [];
  const seen = new Set();
  for (const el of document.querySelectorAll(sel)) {
    if (out.length >= 80) break;
    if (!isVisible(el)) continue;
    const tag = el.tagName.toLowerCase();
    let role = el.getAttribute('role');
    if (!role) {
      if (tag === 'a') role = 'link';
      else if (tag === 'button') role = 'button';
      else if (tag === 'textarea') role = 'textbox';
      else if (tag === 'select') role = 'combobox';
      else if (tag === 'input') {
        const t = (el.getAttribute('type') || 'text').toLowerCase();
        role = t === 'submit' || t === 'button' ? 'button' : t === 'checkbox' ? 'checkbox' : 'textbox';
      } else role = tag;
    }
    const rawName = accName(el) || el.getAttribute('placeholder') || el.value || el.getAttribute('title') || '';
    const name = rawName.replace(/\s+/g, ' ').trim().slice(0, 80);
    const placeholder = el.getAttribute('placeholder') || '';
    const testid = el.getAttribute('data-testid') || '';
    const key = role + '|' + name + '|' + placeholder;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ role, tag, name, placeholder, testid, type: el.getAttribute('type') || '' });
  }
  return out;
}
"""


def _selector_for(item):
    if item.get("testid"):
        return f"testid={item['testid']}"
    role = (item.get("role") or "").strip()
    name = (item.get("name") or "").strip()
    if role and name and role not in ("div", "span", "body", "html"):
        return f"role={role}[name='{name.replace(chr(39), chr(92) + chr(39))}']"
    if name:
        return f"text={name}"
    if item.get("placeholder"):
        return f"placeholder={item['placeholder']}"
    return None


def _stable_selector_for(item):
    """A counter-free variant of the selector, when the accessible name ends in a number.
    Recording later can't rely on today's count, so this is the one worth copying."""
    role = (item.get("role") or "").strip()
    name = (item.get("name") or "").strip()
    stable = _stable_name(name)
    if not stable:
        return None
    if role and role not in ("div", "span", "body", "html"):
        return f"role={role}[name='{stable.replace(chr(39), chr(92) + chr(39))}']"
    return f"text={stable}"


class BrowserSession:
    def __init__(self, storage_state=None, headless=True):
        self._pw = None
        self.browser = None
        self.context = None
        self.page = None
        self._storage = storage_state
        self._headless = headless

    async def start(self):
        self._pw = await async_playwright().start()
        self.browser = await self._pw.chromium.launch(headless=self._headless)
        kwargs = {}
        if self._storage:
            kwargs["storage_state"] = self._storage
        self.context = await self.browser.new_context(**kwargs)
        self.page = await self.context.new_page()
        self.page.set_default_timeout(15000)

    async def close(self):
        try:
            if self.context:
                await self.context.close()
        except Exception:
            pass
        try:
            if self.browser:
                await self.browser.close()
        except Exception:
            pass
        try:
            if self._pw:
                await self._pw.stop()
        except Exception:
            pass

    async def goto(self, url):
        await self.page.goto(url, wait_until="domcontentloaded", timeout=30000)
        await self.page.wait_for_timeout(600)
        return f"已打开 {url}（标题：{await self.page.title()}）"

    async def snapshot(self):
        lines = [f"URL: {self.page.url}", f"TITLE: {await self.page.title()}"]
        try:
            text = (await self.page.inner_text("body"))[:3000]
            lines.append("PAGE TEXT:\n" + text)
        except Exception:
            pass
        try:
            items = await self.page.evaluate(_INTERACTIVE_JS)
        except Exception:
            items = []
        lines.append("INTERACTIVE ELEMENTS:")
        for item in items:
            desc = f"- {item['role']} name={item['name']!r}"
            if item.get("placeholder"):
                desc += f" placeholder={item['placeholder']!r}"
            if item.get("type"):
                desc += f" type={item['type']}"
            selector = _selector_for(item)
            if selector:
                desc += f"  => selector: {selector}"
                stable = _stable_selector_for(item)
                if stable:
                    desc += f"  (stable: {stable})"
            lines.append(desc)
        return "\n".join(lines)

    async def click(self, selector):
        await self.page.click(selector, timeout=15000)
        await self.page.wait_for_timeout(500)
        return f"已点击 {selector}"

    async def type_text(self, selector, text):
        await self.page.fill(selector, text, timeout=15000)
        return f"已在 {selector} 输入内容"

    async def press(self, key):
        await self.page.keyboard.press(key)
        await self.page.wait_for_timeout(300)
        return f"已按键 {key}"

    async def hover(self, selector):
        await self.page.hover(selector, timeout=15000)
        await self.page.wait_for_timeout(300)
        return f"已悬停 {selector}"

    async def scroll(self, amount):
        await self.page.mouse.wheel(0, int(amount))
        await self.page.wait_for_timeout(400)
        return f"已滚动 {amount}px"


def make_tools(session: BrowserSession, plan_holder: dict):
    @tool
    async def goto(url: str) -> str:
        """打开一个网址（整页跳转）。"""
        return await session.goto(url)

    @tool
    async def snapshot() -> str:
        """查看当前页面：URL、可见文本、可交互元素及其建议的 screenplay 选择器。"""
        return await session.snapshot()

    @tool
    async def click(selector: str) -> str:
        """点击元素。selector 用 screenplay 选择器，例如 text=登录 或 role=button[name='Send']。"""
        return await session.click(selector)

    @tool
    async def type_into(selector: str, text: str) -> str:
        """在输入框里输入文本。"""
        return await session.type_text(selector, text)

    @tool
    async def press(key: str) -> str:
        """按键，例如 Enter、Escape、Tab。"""
        return await session.press(key)

    @tool
    async def hover(selector: str) -> str:
        """悬停到元素，可能展开菜单。"""
        return await session.hover(selector)

    @tool
    async def scroll(amount: int) -> str:
        """滚动页面，正数向下，负数向上（像素）。"""
        return await session.scroll(amount)

    @tool
    def submit_plan(chapters_json: str) -> str:
        """完成后调用一次。chapters_json 是 JSON 数组，每项形如：
        {"label":"简短标签","start_url":"该章起始页面","vo":"40-80字中文口播",
         "steps":[{"action":"click","target":"text=登录"},{"action":"type","target":"placeholder=邮箱","value":"a@b.com"}]}。
        steps 只放视觉操作（goto/click/type/press/hover/scroll/wait/pause/callout/highlight）。
        wait/pause 用秒；scroll 的 value 用 down/up 或元素选择器。
        target 一律从 snapshot 的 `=> selector:` 逐字复制；若该条给了 `(stable: …)`，优先用它，
        因为 stable 版去掉了会变的计数（如 Issues 633），录制时才匹配得到。"""
        data = json.loads(chapters_json)
        if isinstance(data, dict):
            data = data.get("chapters", [])
        if not isinstance(data, list) or not data:
            return "章节为空，请提供至少一个章节"
        plan_holder["raw"] = data
        return f"已接收 {len(data)} 个章节"

    return [goto, snapshot, click, type_into, press, hover, scroll, submit_plan]
