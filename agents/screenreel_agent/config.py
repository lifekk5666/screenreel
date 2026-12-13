"""Reuse the same OpenAI-compatible model config as ScreenReel's 模型设置."""
import json
from pathlib import Path

from langchain_openai import ChatOpenAI


def load_model_config(path):
    cfg = json.loads(Path(path).read_text(encoding="utf-8"))
    base = (cfg.get("baseUrl") or "").rstrip("/")
    key = cfg.get("apiKey") or ""
    model = cfg.get("model") or ""
    if not (base and key and model):
        raise RuntimeError("studio/config.json 缺少 baseUrl/apiKey/model，请先在「模型设置」里配置模型")
    return base, key, model


def build_llm(config_path, temperature=0.2):
    base, key, model = load_model_config(config_path)
    return ChatOpenAI(
        model=model,
        base_url=base,
        api_key=key,
        temperature=temperature,
        timeout=120,
        max_retries=2,
    )
