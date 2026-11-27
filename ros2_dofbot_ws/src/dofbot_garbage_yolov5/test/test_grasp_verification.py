"""Unit tests for the post-grasp visual verification window."""

from dataclasses import dataclass

from dofbot_garbage_yolov5.grasp_verification import PostGraspVerifier


@dataclass(frozen=True)
class Target:
    name: str
    center_px: tuple


def test_two_nearby_matching_frames_mean_failed():
    previous = Target("red", (320, 260))
    verifier = PostGraspVerifier(previous, 10.0, max_frames=5, timeout_s=1.2)
    assert verifier.observe([Target("red", (326, 257))], 10.1) is None
    result = verifier.observe([Target("RED", (322, 264))], 10.2)
    assert result.status == "failed"
    assert result.matching_frames == 2


def test_single_match_is_not_enough_before_frame_limit():
    previous = Target("blue", (200, 180))
    verifier = PostGraspVerifier(previous, 20.0, max_frames=3, timeout_s=1.2)
    assert verifier.observe([Target("blue", (201, 179))], 20.1) is None
    assert verifier.observe([], 20.2) is None
    result = verifier.observe([], 20.3)
    assert result.status == "success"
    assert result.matching_frames == 1


def test_late_matching_target_cannot_reverse_the_result():
    previous = Target("green", (400, 300))
    verifier = PostGraspVerifier(previous, 30.0, max_frames=5, timeout_s=0.5)
    result = verifier.observe([Target("green", (401, 301))], 30.6)
    assert result.status == "success"
    assert result.frames_seen == 0


def test_other_class_or_distant_same_class_does_not_match():
    previous = Target("yellow", (100, 100))
    verifier = PostGraspVerifier(previous, 40.0, max_frames=2, timeout_s=1.2)
    assert verifier.observe([Target("red", (102, 101))], 40.1) is None
    result = verifier.observe([Target("yellow", (180, 180))], 40.2)
    assert result.status == "success"
    assert result.matching_frames == 0
