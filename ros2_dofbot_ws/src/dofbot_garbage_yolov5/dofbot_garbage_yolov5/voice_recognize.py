"""Command-line smoke test for the course WeNet OM model."""

import argparse
import json
import os
from pathlib import Path

from .wenet_asr import WeNetASR


def default_wenet_dir():
    return Path(os.environ.get("WENET_DIR", "/home/HwHiAiUser/RobotArm/WeNet"))


def build_parser():
    base = default_wenet_dir()
    parser = argparse.ArgumentParser(description="WeNet OM speech recognition test")
    parser.add_argument("--model", type=Path, default=base / "offline_encoder.om")
    parser.add_argument("--vocab", type=Path, default=base / "vocab.txt")
    parser.add_argument("--audio", type=Path, default=base / "sample.wav")
    parser.add_argument("--device-id", type=int, default=0)
    return parser


def main(argv=None):
    options = build_parser().parse_args(argv)
    recognizer = WeNetASR(options.model, options.vocab, options.device_id)
    result = recognizer.transcribe(options.audio)
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()

