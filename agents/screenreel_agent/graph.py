"""LangGraph pipeline: explore -> record (per chapter) -> report.

The whole run is one job (one Python process). Each node emits JSONL events on
stdout; studio/server.mjs relays them to the browser as SSE.
"""
from __future__ import annotations

import asyncio
import json
import os
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Any, List, Optional, TypedDict

from langgraph.graph import END, StateGraph

from .browse import BrowserSession, make_tools
from .config import build_llm
from .events import emit
from .record import failed_step_index, record_chapter, take_for_clip
from .schemas import Chapter, VideoPlan

# Steps that only decorate the frame. If one of these fails to match, the chapter is
# still worth keeping: the real click/typing/scroll already happened on screen. So we
# drop the offending decoration and re-record instead of throwing the chapter away.
DECORATIVE_STEPS = {"callout", "highlight", "zoomTo"}

# Snapshot text is cheap to cut: past a few KB the planner stops reading it anyway.
_SNAPSHOT_BUDGET = 24000


def _step_action(step: dict) -> str:
    for key in step:
        return key
    return ""


def _perf(state: AgentState) -> dict:
    """Perf knobs come from the project's openvidstudio.config.json (the same file the
    JS pipeline reads), so there is one place to tune concurrency for the whole run."""
    cfg = {}
    try:
        perf_path = os.path.join(state["projectRoot"], "openvidstudio.config.json")
        with open(perf_path, encoding="utf-8") as f:
            cfg = json.load(f).get("perf") or {}
    except Exception:  # noqa: BLE001 - a missing/broken config just means defaults
        cfg = {}
    r = cfg.get("record") or {}

    def clamp(v, lo, hi, dflt):
        try:
            n = int(v)
            return n if lo <= n <= hi else dflt
        except (TypeError, ValueError):
            return dflt

    return {"record": {"concurrency": clamp(r.get("concurrency"), 1, 8, 2), "retries": clamp(r.get("retries"), 0, 5, 1)}}


class AgentState(TypedDict, total=False):
    title: str
    url: str
    urls: List[str]
    goal: str
    storageState: Optional[str]
    configPath: str
    targetDurationSeconds: int
    workDir: str
    projectRoot: str
    apiBase: str
    autoGenerate: bool
    plan: Any
    results: List[dict]
    slug: Optional[str]


EXPLORE_INSTRUCTIONS = """你是一名桌面 16:9 产品演示片的"录屏导演"。你的任务是用浏览器工具探索目标网站，
理解完成目标所需的主流程，并把它拆成 3 个"自包含、有动作"的章节，交给后续逐章录制。

要求：
- 优先使用可访问性选择器：text=…、role=button[name='…']、label=…、placeholder=…、testid=…。
- **选择器必须从 snapshot 里逐字复制**（snapshot 每条都给了 `=> selector:`）。不要自己编名字、不要改标点或空格。
- **不要用带动态内容的名称**：数字计数（Issues 633）、星标数、文件列表项、提交哈希都会变，录的时候匹配不到。
  优先用不带数字的稳定名称（role=link[name='Issues']）、testid=…、或带 href 的链接文本。
- 每个章节必须能独立录制：给它一个 start_url（尽量用能直达该步骤状态的深链）。
- 每个章节写一句中文口播 vo：30~60 字，口语化、有信息量，开头不要客套话。
- **每章至少要有一个"可缩放的动作"**：真实点击 / 输入 / 悬停（例如展开区块、切换标签、点复制按钮、在搜索框输入、点导航）。只用滚动的章节是失败的。
- 用 callout（气泡标注）或 highlight（聚光）指出关键元素/结论，至少用一次；它们的 target 同样要能匹配到（宁可少一个，也不要写一个可能匹配不到的）。
  **标注只能指向"画面上看得见的东西"**。不要用 `Permalink:`、`anchor`、`skip-link`、`aria-hidden` 这类隐藏锚点，
  也不要指向只在 hover 时才出现的控件——它们有尺寸但没有画面，标注会变成一个空框或一片全黑。
  判断标准：先 snapshot 里能读到它的文字，再确认这段文字此刻就显示在页面上。
- **滚动要用目标元素，不要靠次数猜**：`scroll` 的 value 直接写"要滚到的那个元素的选择器"，
  录制器会把它滚进视野并居中。只写 down/up 是在赌页面长度，换一屏就滚不到位——
  结果就是口播讲"看目录"、画面还停在页头。确实要按屏滚动时，最多连写两次。
- **面向桌面 16:9 取景**：录制视口是 1280×720 CSS，页面会以桌面布局呈现。因此：
  优先选桌面布局中清晰可见、边界明确的目标（标题、卡片、导航项、表格区域、按钮），
  可以使用桌面导航、多列栏和宽表格，但不要选被固定浮层遮挡或只在 hover 时出现的控件。
  目标在画面里尽量占屏 10% 以上，太小就换一个更外层、更显眼的元素。
- **动作安全边界**：只做同页、非破坏性、可逆的动作；绝不提交表单、不发送/删除消息、不购买、不离开目标站点。
- 每个章节的 steps 只放"视觉操作"：goto / click / type / press / hover / scroll / wait / pause / callout / highlight / zoomTo。
  不要包含字幕、标题卡或配音（audio/say/title/end 一律不要）。
  单位约定：wait/pause 的单位是"秒"（wait 也可给要等待的元素文本）；scroll 的 value 用 down/up 或元素选择器（不要写像素）；select 的 value 是要选的 option 文本；callout/highlight 的 target 是元素选择器、value 是要显示的标注文字。
- 3 章合起来在约 {duration} 秒内讲清目标。
- **三段要像一条连续讲解，而不是三个孤岛**：第 1 章抛出"它解决什么问题"，第 2 章承接"它怎么组织内容"，第 3 章收束"读者能得到什么 / 目录一路走到 Mini-Octop"。每章 vo 开头一句话回扣上一章（如"看过整体定位，再看目录结构……"），结尾给下一章留钩子（如"具体怎么落地，往下看"）；三章的 sourceUrl 默认用同一页面，只有确有必要时才用深链，且链接文字要和目标一致。
- 探索要克制：总共不超过 6 次工具调用；不要点击会离开目标页面的链接（优先 snapshot / scroll）。
- 完成后立即调用 submit_plan，传入 JSON 数组（每个元素一个章节）。不要无限探索，不要提交空计划。"""


def _build_agent(llm, tools, instructions):
    """Prefer DeepAgents; fall back to a plain LangGraph ReAct agent."""
    try:
        from deepagents import create_deep_agent

        try:
            return create_deep_agent(tools=tools, instructions=instructions, model=llm)
        except TypeError:
            return create_deep_agent(tools=tools, system_prompt=instructions, model=llm)
    except Exception:
        from langgraph.prebuilt import create_react_agent

        try:
            return create_react_agent(llm, tools, prompt=instructions)
        except TypeError:
            return create_react_agent(llm, tools, state_modifier=instructions)


def _extract_json_array(text: str):
    start = text.find("[")
    end = text.rfind("]")
    if start < 0 or end < 0 or end <= start:
        raise RuntimeError("模型没有返回 JSON 章节数组")
    return json.loads(text[start : end + 1])


async def _plan_from_snapshot(llm, state: AgentState, snapshot_text: str) -> VideoPlan:
    """Guaranteed planner: one structured call over the page snapshot (no tool loop)."""
    prompt = (
        f"目标：{state['goal']}\n起始网址：{state['url']}\n"
        "下面是目标页面的内容快照（含可交互元素与建议选择器）：\n"
        f"{snapshot_text[:6000]}\n\n"
        f"请规划 3 个章节，合起来约 {state.get('targetDurationSeconds', 40)} 秒讲清目标。"
        "每个章节是一个对象：label、start_url、vo（30-60 字中文口播）、steps。"
        "每章至少安排一个真实点击/输入/悬停动作（同页、非破坏、可逆），再加 callout 或 highlight 强调重点。"
        "steps 只允许 goto/click/type/press/hover/scroll/wait/pause/callout/highlight/zoomTo；"
        "scroll 用 \"down\"/\"up\"，wait/pause 用秒，callout/highlight 用 target+value(文字)。"
        "target 必须从快照里标注的 selector 逐字复制；带计数的名称（如 Issues 633）优先用 stable 版去数字写法，"
        "否则录制时会匹配不到。只输出一个 JSON 数组，不要解释、不要代码块。"
    )
    resp = await llm.ainvoke(prompt)
    text = resp.content if isinstance(resp.content, str) else str(resp.content)
    data = _extract_json_array(text)
    return VideoPlan(chapters=[Chapter(**c) for c in data])


async def _explore(state: AgentState, llm) -> VideoPlan:
    emit("phase", phase="explore", label="探索页面", status="running")
    # A video may walk through more than one site (analyse a repo, then demo the thing
    # it ships). Explore each in turn, then plan across all of them in one pass, because
    # the chapters are already ordered along the user's story.
    urls = [u for u in (state.get("urls") or [state["url"]]) if u]
    session = BrowserSession(storage_state=state.get("storageState"))
    await session.start()
    plan_holder: dict = {}
    plan = None
    snapshot_text = ""
    try:
        await session.goto(urls[0])
        tools = make_tools(session, plan_holder)
        instructions = EXPLORE_INSTRUCTIONS.format(duration=state.get("targetDurationSeconds", 60))
        site_lines = "\n".join(f"- {u}" for u in urls)
        user_msg = (
            f"目标网址（按顺序）：\n{site_lines}\n"
            f"目标：{state['goal']}\n"
            "请先 snapshot 看看页面，再用工具做不超过 6 次操作；不要点击会离开目标页面的链接。"
            "如果给了多个网址，请为每个站点安排章节，让整条片子按这个顺序讲下来。"
            "理解后务必调用 submit_plan 提交章节，不要无限探索。"
        )
        try:
            agent = _build_agent(llm, tools, instructions)
            await agent.ainvoke(
                {"messages": [{"role": "user", "content": user_msg}]},
                config={"recursion_limit": 30},
            )
        except Exception as exc:  # noqa: BLE001 - agent may loop; fall back to snapshot planning
            emit("log", f"探索 agent 未完成（{type(exc).__name__}），改用单次快照规划")

        raw = plan_holder.get("raw")
        if raw:
            plan = VideoPlan(chapters=[Chapter(**c) for c in raw])
        else:
            # Snapshot every site so the planner can assign chapters to all of them.
            parts = []
            for u in urls:
                try:
                    await session.goto(u)
                    parts.append(f"===== 站点 {u} =====\n{await session.snapshot()}")
                except Exception as exc:  # noqa: BLE001 - one dead site must not kill the plan
                    parts.append(f"===== 站点 {u}（无法打开：{exc}）=====")
            snapshot_text = "\n\n".join(parts)
            emit("log", f"使用页面快照直接规划章节（{len(urls)} 个站点）")
            plan = await _plan_from_snapshot(llm, state, snapshot_text[:_SNAPSHOT_BUDGET])
    finally:
        await session.close()

    if not plan or not plan.chapters:
        raise RuntimeError("未能生成章节规划")
    _ensure_start_urls(plan, urls)
    emit("phase", phase="explore", label=f"规划完成：{len(plan.chapters)} 个章节", status="done")
    return plan


# The planner is free to leave start_url empty; every chapter still has to open a page,
# so fall back to the first site (or the one whose host its label/vo mentions).
def _ensure_start_urls(plan: VideoPlan, urls: List[str]) -> None:
    for ch in plan.chapters:
        if ch.start_url:
            continue
        blob = f"{ch.label} {ch.vo}".lower()
        hit = next((u for u in urls[1:] if any(tok and tok in blob for tok in _host_tokens(u))), None)
        ch.start_url = hit or urls[0]


def _host_tokens(url: str) -> List[str]:
    try:
        host = urllib.parse.urlparse(url).netloc.lower()
    except Exception:  # noqa: BLE001
        return []
    parts = [p for p in host.split(".") if len(p) > 3 and p not in ("www", "com", "org", "net")]
    return parts


def _seconds(value, default, lo, hi):
    try:
        n = float(value)
    except (TypeError, ValueError):
        return default
    return max(lo, min(hi, n))


# The default delivery is a desktop 16:9 video. Recording through a 1280x720 CSS viewport at
# 1.5x device scale produces exactly 1920x1080 device pixels, so the capture lands on the
# final frame 1:1 -- no crop, downscale or resampling. Keep these three values locked together.
RECORD_VIEWPORT = {"width": 1280, "height": 720}
RECORD_DEVICE_SCALE = 1.5
RECORD_OUTPUT = {"width": 1920, "height": 1080}
# No letterbox inside the footage: ScreenReel composites the recording onto its own frame, so
# padding here would be a second border inside ours.
RECORD_PADDING = 0


def _record_geometry() -> dict:
    """Desktop capture geometry: viewport * scale lands exactly on the 1920x1080 output."""
    return {
        "viewport": dict(RECORD_VIEWPORT),
        "scale": RECORD_DEVICE_SCALE,
        "output": dict(RECORD_OUTPUT),
    }


def _build_scenario(state: AgentState, chapter: Chapter) -> dict:
    steps = []
    for step in chapter.steps:
        if step.action == "goto":
            steps.append({"goto": str(step.value or step.target or state["url"])})
        elif step.action == "click":
            steps.append({"click": str(step.target)})
        elif step.action == "type":
            steps.append({"type": str(step.value or ""), "into": str(step.target)})
        elif step.action == "press":
            steps.append({"press": str(step.value or "Enter")})
        elif step.action == "hover":
            steps.append({"hover": str(step.target)})
        elif step.action == "scroll":
            # screenreplay: scroll takes a direction (down/up) or an element selector,
            # not a pixel amount.
            val = str(step.value if step.value is not None else (step.target or "down")).strip()
            if val.lstrip("-").isdigit():
                val = "down" if int(val) >= 0 else "up"
            steps.append({"scroll": val})
        elif step.action == "select":
            steps.append({"select": str(step.target), "option": str(step.value or "")})
        elif step.action == "wait":
            # wait takes seconds (or a selector to wait for); clamp to the 0..120 schema.
            steps.append({"wait": _seconds(step.value, 1.5, 0.1, 120.0)})
        elif step.action == "pause":
            steps.append({"pause": _seconds(step.value, 1.0, 0.0, 30.0)})
        elif step.action == "callout":
            item = {"callout": str(step.target), "text": str(step.value or step.target or "")}
            if step.sync_to:
                item["syncTo"] = str(step.sync_to)
            steps.append(item)
        elif step.action == "highlight":
            item = {"highlight": str(step.target), "text": str(step.value or step.target or "")}
            if step.sync_to:
                item["syncTo"] = str(step.sync_to)
            steps.append(item)
        elif step.action == "zoomTo":
            steps.append({"zoomTo": str(step.target), "duration": _seconds(step.value, 1.0, 0.5, 15.0)})

    # The recorder pre-loads `scenario.url` before it starts capturing (it has to, or the capture
    # would begin on a blank page). A first step that navigates to that same URL therefore loads
    # the page a SECOND time, on camera: the chapter opens with several seconds of the browser
    # sitting on a page it already had. Dropping that redundant step is what removes the dead
    # opening -- the pipeline can then play the footage at 1x instead of easing in at 0.5x to
    # cover the stall.
    #
    # A first step pointing somewhere ELSE is real movement and is kept as-is.
    base = (chapter.start_url or state["url"] or "").rstrip("/")
    while steps and "goto" in steps[0] and str(steps[0].get("goto", "")).rstrip("/") == base:
        steps.pop(0)

    # `syncTo` is studio metadata (which narration word an annotation belongs to). The recorder's
    # scenario schema is strict and rejects unknown keys, so the scenario carries clean steps;
    # the annotated list is kept on the chapter so the pipeline can still read the intent back
    # out of the plan it writes to script.json.
    chapter.steps_annotated = [dict(s) for s in steps]
    clean_steps = [{k: v for k, v in s.items() if k != "syncTo"} for s in steps]
    # Give the page a beat to settle before the first recorded move so the opening frame is
    # stable (skip when the plan already waits first). Softens the intro -> first-action cut.
    if not clean_steps or not ({"wait", "pause"} & set(clean_steps[0])):
        clean_steps = [{"wait": 0.8}] + clean_steps

    # Raw-motion footage: ScreenReel (Remotion) owns the frame, background, captions and
    # 16:9 composition; screenplay only bakes the in-screen motion (auto-zoom, cursor,
    # click ripple) so we don't double-frame.
    geo = _record_geometry()
    scenario = {
        "url": chapter.start_url or state["url"],
        "viewport": geo["viewport"],
        "scale": geo["scale"],
        "output": geo["output"],
        "style": {
            "background": "#0e1219",
            "padding": RECORD_PADDING,
            "radius": 0,
            "shadow": False,
            # Let the recorder add a gentle in-screen zoom on clicks (a "camera" effect):
            # the page still frames fully at rest, actions get emphasis. Remotion owns the
            # final composition, so this is only the in-page motion.
            # The recorder's own cursor/click are turned off: Remotion draws a vector cursor and
            # click ripples from take.json coordinates, which stays smooth and never doubles up.
            "autoZoom": False,
            "cursor": "none",
            "click": "none",
            "accent": "#c2410c",
            "captions": False,
        },
        "steps": clean_steps,
    }
    if state.get("storageState"):
        scenario["auth"] = {"storageState": state["storageState"]}
    return scenario


def _record(state: AgentState, plan: VideoPlan) -> List[dict]:
    emit("phase", phase="record", label="逐章录制", status="running")
    work = state["workDir"]
    perf = _perf(state)
    results: List[dict] = [None] * len(plan.chapters)  # index by chapter, not by finish time

    def film_chapter(i: int, chapter: Chapter) -> dict:
        cid = f"ch{i + 1:02d}"
        emit("chapter-start", id=cid, label=chapter.label)
        scenario = _build_scenario(state, chapter)
        scenario_path = os.path.join(work, f"{cid}.json")
        source_url = scenario["url"]
        with open(scenario_path, "w", encoding="utf-8") as f:
            json.dump(scenario, f, ensure_ascii=False, indent=2)

        clip = None
        last_err = None
        # The recorder navigates with waitUntil="load" and a fixed 60s budget. On a heavy page
        # over a slow link the load event can land well past that (104s measured on one GitHub
        # repo page) -- but every attempt leaves the Chromium profile's HTTP cache warmer than
        # the last, and the retry after a timeout finished in 41s where the first gave up at 60.
        # A load timeout is therefore retried more times than a normal failure, because the act
        # of failing is what makes the next attempt viable.
        base_attempts = perf["record"]["retries"] + 1
        load_timeout_attempts = base_attempts + 2
        attempt = 0
        while True:
            attempt += 1
            try:
                clip = record_chapter(state["projectRoot"], scenario_path)
                if clip and os.path.exists(clip):
                    break
                clip = None
                last_err = "未找到录制的 mp4 输出"
            except Exception as exc:  # noqa: BLE001 - retry then record the failure
                last_err = str(exc)
                # A decoration failed to match: drop just that step and try again. The
                # visible actions before it already played, so the footage is still usable.
                idx = failed_step_index(last_err)
                steps = scenario["steps"]
                if idx is not None and 0 <= idx - 1 < len(steps):
                    action = _step_action(steps[idx - 1])
                    if action in DECORATIVE_STEPS:
                        steps.pop(idx - 1)
                        emit("log", f"[{cid}] 第 {attempt} 次：{action} 匹配不到，跳过该装饰步骤重录")
                        with open(scenario_path, "w", encoding="utf-8") as f:
                            json.dump(scenario, f, ensure_ascii=False, indent=2)
                        last_err = None
                        continue
            emit("log", f"[{cid}] 第 {attempt} 次录制失败：{last_err}")

            is_load_timeout = "page.goto" in (last_err or "") and "Timeout" in (last_err or "")
            if is_load_timeout and attempt < load_timeout_attempts:
                emit("log", f"[{cid}] 页面加载超时（缓存已预热），继续重试 {attempt + 1}/{load_timeout_attempts}")
                continue
            if attempt >= base_attempts:
                break

        if clip:
            take = take_for_clip(clip)
            annotated = getattr(chapter, "steps_annotated", scenario["steps"])
            emit(
                "chapter-done",
                id=cid,
                label=chapter.label,
                vo=chapter.vo,
                clipPath=clip,
                sourceUrl=source_url,
                steps=annotated,
                takePath=take,
            )
            return {
                "id": cid,
                "label": chapter.label,
                "vo": chapter.vo,
                "clipPath": clip,
                "sourceUrl": source_url,
                "steps": annotated,
                "takePath": take,
            }
        emit("chapter-failed", id=cid, label=chapter.label, error=last_err)
        return {"id": cid, "label": chapter.label, "vo": chapter.vo, "clipPath": None, "sourceUrl": source_url}

    # Chapters are independent: each own process, own scenario, own output file. Run a
    # bounded number in parallel and keep results in chapter order regardless of which
    # finishes first, so the final video's segment order is stable.
    with ThreadPoolExecutor(max_workers=max(1, min(perf["record"]["concurrency"], len(plan.chapters)))) as pool:
        futures = {pool.submit(film_chapter, i, ch): i for i, ch in enumerate(plan.chapters)}
        for fut in as_completed(futures):
            results[futures[fut]] = fut.result()

    ok = sum(1 for r in results if r and r["clipPath"])
    emit("phase", phase="record", label=f"录制完成：{ok}/{len(results)} 章", status="done")
    return [r for r in results if r]


def _report(state: AgentState, results: List[dict]) -> str:
    emit("phase", phase="report", label="导入并建段落", status="running")
    kept = [r for r in results if r.get("clipPath")]
    dropped = [r["id"] for r in results if not r.get("clipPath")]
    if dropped:
        emit("log", f"跳过未录成的章节：{', '.join(dropped)}")
    if not kept:
        raise RuntimeError("所有章节都未录成，无法导入")
    auto_generate = bool(state.get("autoGenerate", True))
    payload = {
        "title": state["title"],
        "url": state["url"],
        "urls": state.get("urls") or [state["url"]],
        "segments": [
            {
                "vo": r["vo"],
                "clipPath": r["clipPath"],
                "label": r.get("label"),
                "sourceUrl": r.get("sourceUrl"),
                "steps": r.get("steps"),
                "takePath": r.get("takePath"),
            }
            for r in kept
        ],
        "autoGenerate": auto_generate,
    }
    url = state["apiBase"].rstrip("/") + "/api/videos/import"
    req = urllib.request.Request(
        url,
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=120) as resp:
        body = json.loads(resp.read().decode("utf-8"))
    slug = body.get("slug")
    emit("phase", phase="report", label=f"已导入：{slug}", status="done")
    emit("done", slug=slug, autoGenerate=auto_generate, failed=bool(dropped))
    return slug


def build_graph(llm):
    async def explore_node(s):
        return {"plan": await _explore(s, llm)}

    graph = StateGraph(AgentState)
    graph.add_node("explore", explore_node)
    graph.add_node("record", lambda s: {"results": _record(s, s["plan"])})
    graph.add_node("report", lambda s: {"slug": _report(s, s["results"])})
    graph.set_entry_point("explore")
    graph.add_edge("explore", "record")
    graph.add_edge("record", "report")
    graph.add_edge("report", END)
    return graph.compile()


def run(input_dict: dict):
    llm = build_llm(input_dict["configPath"])
    return asyncio.run(build_graph(llm).ainvoke(input_dict))
