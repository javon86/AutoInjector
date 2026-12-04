#!/usr/bin/env python3
"""📏 Prove quality from the command line: a blind benchmark of a book against human-written stories you own.

Usage (from the akowe folder):
    python tools/prove_quality.py selftest
    python tools/prove_quality.py books
    python tools/prove_quality.py plan --book <book id> --compare <folder of stories>
    python tools/prove_quality.py run  --book <book id> --compare <folder of stories> [--max-calls 60] [--yes]
    python tools/prove_quality.py kit  --book <book id> --compare <folder of stories> --out <folder>
    python tools/prove_quality.py answers --book <book id> --kit <kit id> --file <answers.csv>

The same as ``python -m akowe.quality_proof …`` (see akowe/quality_proof.py). It uses the running Akọwe when there is
one, else the data folder (--data-dir, AKOWE_DATA or the default)."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from akowe.quality_proof import main  # noqa: E402 - after the path is set

if __name__ == "__main__":
    sys.exit(main())
