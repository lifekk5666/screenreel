"""Structured shape of the recording plan the agent must produce."""
from typing import List, Literal, Optional, Union

from pydantic import BaseModel, Field

Action = Literal[
    "goto", "click", "type", "press", "hover", "scroll", "select", "wait", "pause",
    "callout", "highlight", "zoomTo",
]


class Step(BaseModel):
    action: Action
    target: Optional[Union[str, int, float]] = Field(
        None, description="Screenplay selector, e.g. text=登录 or role=button[name='Send']"
    )
    value: Optional[Union[str, int, float]] = Field(
        None, description="typed text, key, scroll direction, or wait/pause seconds"
    )
    sync_to: Optional[str] = Field(
        None,
        alias="syncTo",
        description=(
            "For callout/highlight: the word in this chapter's narration that the annotation "
            "belongs to. The studio pins the action to the moment that word is spoken, instead "
            "of letting a single linear scale guess."
        ),
    )

    model_config = {"populate_by_name": True}


class Chapter(BaseModel):
    label: str = Field(..., description="short chapter label")
    start_url: Optional[str] = Field(None, description="page this chapter begins at; defaults to the target url")
    vo: str = Field(..., description="one-line Chinese narration, 40-80 characters")
    steps: List[Step] = Field(default_factory=list, description="visual-only steps, no captions/voice")

    # The recording graph stashes the sync-annotated step list here after building the
    # recorder scenario (steps_annotated), which is studio metadata rather than model
    # output. Allow that extra attribute without adding it to the structured-output schema.
    model_config = {"extra": "allow"}


class VideoPlan(BaseModel):
    chapters: List[Chapter]
