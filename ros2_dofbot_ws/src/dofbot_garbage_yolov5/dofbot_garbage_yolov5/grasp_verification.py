"""Short, frame-bounded visual verification after one sorting action."""

from dataclasses import dataclass
import math


def targets_match(first, second, tolerance_px=25.0):
    """Return whether two detections describe the same class and image location."""
    if first is None or second is None:
        return False
    if str(first.name).strip().lower() != str(second.name).strip().lower():
        return False
    dx = float(first.center_px[0]) - float(second.center_px[0])
    dy = float(first.center_px[1]) - float(second.center_px[1])
    return math.hypot(dx, dy) <= float(tolerance_px)


@dataclass(frozen=True)
class VerificationResult:
    """A completed post-grasp verification decision."""

    status: str
    reason: str
    frames_seen: int
    matching_frames: int


class PostGraspVerifier:
    """Decide whether the just-sorted target is still at its old position."""

    def __init__(
        self,
        target,
        started_at,
        max_frames=5,
        timeout_s=1.2,
        required_matches=2,
        tolerance_px=30.0,
    ):
        self.target = target
        self.started_at = float(started_at)
        self.max_frames = int(max_frames)
        self.timeout_s = float(timeout_s)
        self.required_matches = int(required_matches)
        self.tolerance_px = float(tolerance_px)
        if self.max_frames < 1:
            raise ValueError("max_frames must be at least 1")
        if self.timeout_s <= 0:
            raise ValueError("timeout_s must be positive")
        if not 1 <= self.required_matches <= self.max_frames:
            raise ValueError("required_matches must be between 1 and max_frames")
        if self.tolerance_px <= 0:
            raise ValueError("tolerance_px must be positive")
        self.frames_seen = 0
        self.matching_frames = 0
        self.result = None

    def observe(self, detections, now):
        """Consume one fresh frame and return a result when the window closes."""
        if self.result is not None:
            return self.result

        # Check the deadline before accepting the current frame. A late frame must
        # never turn a previously completed grasp into a failure.
        if float(now) - self.started_at > self.timeout_s:
            self.result = VerificationResult(
                "success",
                "verification time window expired without enough matches",
                self.frames_seen,
                self.matching_frames,
            )
            return self.result

        self.frames_seen += 1
        matched = any(
            targets_match(self.target, item, self.tolerance_px)
            for item in detections
        )
        if matched:
            self.matching_frames += 1

        if self.matching_frames >= self.required_matches:
            self.result = VerificationResult(
                "failed",
                "the previous target is still visible near its original position",
                self.frames_seen,
                self.matching_frames,
            )
        elif self.frames_seen >= self.max_frames:
            self.result = VerificationResult(
                "success",
                "fresh verification frames contain no persistent previous target",
                self.frames_seen,
                self.matching_frames,
            )
        return self.result
