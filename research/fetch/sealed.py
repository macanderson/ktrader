"""The series whose newest trades no loader reads: they are held back for a test (``study/common.py``)."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "study"))
import common as c  # noqa: E402

# The first instant that stays unread, by series. A series that settles on the index of a held-back one is held
# from the same instant: KXBTC5M (every third window closes with a 15-minute one; it opened on 28 December 2026,
# so all of it) and KXBTC (range buckets over the hours of KXBTCD).
SEALED = {
    "KXBTC15M": c.HOLDOUT_15M,
    "KXBTC5M": c.HOLDOUT_15M,
    "KXBTCD": c.HOLDOUT_HOURLY,
    "KXBTC": c.HOLDOUT_HOURLY,
}
