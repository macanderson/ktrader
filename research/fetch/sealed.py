"""The series whose newest trades no loader reads: they are held back for a test (``study/common.py``)."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "study"))
import common as c  # noqa: E402

# The first instant that stays unread, by series.
SEALED = {"KXBTC15M": c.HOLDOUT_15M, "KXBTCD": c.HOLDOUT_HOURLY}
