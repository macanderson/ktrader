"""Run: uv run --with httpx --with pandas --with pyarrow --with scipy --with pytest pytest research/model/test_export_coins.py"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).parent))
import export_coins  # noqa: E402


def test_a_coin_without_an_index_is_left_out_and_the_files_are_written(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    class Bitcoin:
        index = np.array([1.0])

        def __init__(self, *_: object) -> None: ...

        def _minute_variance(self) -> np.ndarray:
            return np.ones(1 + export_coins.c.DAY)

    monkeypatch.setattr(export_coins.official, "Official", Bitcoin)
    monkeypatch.setattr(export_coins, "OUT", tmp_path)
    monkeypatch.setattr("coin_index.DATA", tmp_path)
    monkeypatch.setattr(sys, "argv", ["export_coins.py", "--coins", "FOO"])
    export_coins.main()
    assert "FOO: left out" in capsys.readouterr().out
    assert json.loads((tmp_path / "volatility-coins.json").read_text()) == {}
