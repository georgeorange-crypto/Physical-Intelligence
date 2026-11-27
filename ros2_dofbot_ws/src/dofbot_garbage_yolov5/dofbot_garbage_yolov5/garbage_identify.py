"""Detection, pixel mapping, ROS 2 IK requests, and sorting orchestration."""

from dataclasses import dataclass
from pathlib import Path
import math

import cv2
import rclpy
from cv_bridge import CvBridge
from dofbot_info.srv import Kinemarics
from sensor_msgs.msg import Image

from .calibration import default_calibration_path, load_calibration
from .garbage_grap import GarbageGrapMove, MotionSafetyError
from .npu_utils import get_labels_from_txt, infer_image


@dataclass(frozen=True)
class Detection:
    name: str
    confidence: float
    box: tuple
    center_px: tuple
    arm_xy: tuple


class GarbageIdentifier:
    MODEL_CONFIG = {
        "conf_threshold": 0.70,
        "iou_threshold": 0.50,
        "input_shape": (640, 640),
        "max_detections": 20,
    }

    def __init__(self, node, dry_run=False, arm=None, calibration_path=None):
        self.node = node
        self.bridge = CvBridge()
        self.image_publisher = node.create_publisher(Image, "cam_data", 10)
        self.ik_client = node.create_client(Kinemarics, "trial_service")

        package_dir = Path(__file__).resolve().parent
        model_path = package_dir / "model" / "yolov5s_bs1.om"
        label_path = package_dir / "model" / "coco_names.txt"
        offset_path = package_dir / "config" / "offset.txt"
        for required in (model_path, label_path, offset_path):
            if not required.exists():
                raise FileNotFoundError(required)

        from ais_bench.infer.interface import InferSession

        self.model = InferSession(0, str(model_path))
        self.labels = get_labels_from_txt(label_path)
        self.allowed_classes = {"red", "yellow", "green", "blue"}
        self.calibration_path = Path(calibration_path) if calibration_path else default_calibration_path()
        self.calibration = load_calibration(self.calibration_path)
        offsets = self.calibration.get("offset_m", {})
        self.x_offset = float(offsets.get("x", 0.0))
        self.y_offset = float(offsets.get("y", 0.0))
        if not self.calibration_path.exists():
            self.x_offset, self.y_offset = self._read_offsets(offset_path)
        self.motion = GarbageGrapMove(
            arm=arm, dry_run=dry_run, calibration=self.calibration
        )

    @staticmethod
    def _read_offsets(path):
        with open(path, encoding="utf-8") as offset_file:
            values = [float(line.strip()) for line in offset_file if line.strip()]
        if len(values) != 2:
            raise ValueError("offset.txt must contain x_offset and y_offset on separate lines")
        return values[0], values[1]

    def pixel_to_arm(self, center_x, center_y):
        """Map a 640x480 rectified pixel centre to the course arm XY frame."""
        mapping = self.calibration.get("pixel_mapping", {})
        arm_x = (center_x - float(mapping.get("center_x_px", 320.0))) / float(
            mapping.get("x_pixels_per_meter", 4000.0)
        )
        arm_y = (
            (
                float(mapping.get("image_bottom_y_px", 480.0)) - center_y
            )
            / float(mapping.get("y_pixels_per_meter", 3000.0))
        ) * float(mapping.get("y_scale", 0.8)) + float(
            mapping.get("y_origin_m", 0.19)
        )
        return round(arm_x, 5), round(arm_y, 5)

    def refresh_runtime_calibration(self):
        offsets = self.calibration.get("offset_m", {})
        self.x_offset = float(offsets.get("x", 0.0))
        self.y_offset = float(offsets.get("y", 0.0))

    def infer(self, frame):
        rows, annotated = infer_image(frame, self.model, self.labels, self.MODEL_CONFIG)
        detections = []
        for x1, y1, x2, y2, confidence, class_id in rows:
            name = self.labels.get(int(class_id), f"class_{int(class_id)}")
            if name.strip().lower() not in self.allowed_classes:
                continue
            center_x = int(round((x1 + x2) / 2))
            center_y = int(round((y1 + y2) / 2))
            arm_xy = self.pixel_to_arm(center_x, center_y)
            cv2.circle(annotated, (center_x, center_y), 5, (0, 0, 255), -1)
            detections.append(
                Detection(
                    name=name,
                    confidence=float(confidence),
                    box=(float(x1), float(y1), float(x2), float(y2)),
                    center_px=(center_x, center_y),
                    arm_xy=arm_xy,
                )
            )
        return detections, annotated

    @staticmethod
    def select_target(detections):
        """Choose the nearest block first; use confidence as a tiebreaker."""
        if not detections:
            return None
        return min(detections, key=lambda item: (item.arm_xy[1], -item.confidence))

    def publish_image(self, frame):
        message = self.bridge.cv2_to_imgmsg(frame, encoding="bgr8")
        message.header.stamp = self.node.get_clock().now().to_msg()
        message.header.frame_id = "camera"
        self.image_publisher.publish(message)

    def request_ik(self, arm_xy, timeout_sec=8.0):
        if not self.ik_client.wait_for_service(timeout_sec=timeout_sec):
            raise RuntimeError("trial_service is unavailable; start dofbot_server first")

        request = Kinemarics.Request()
        request.tar_x = float(arm_xy[0] + self.x_offset)
        request.tar_y = float(arm_xy[1] + self.y_offset)
        request.tar_z = float(self.calibration.get("grasp_z_m", 0.0))
        request.roll = 0.0
        request.pitch = 0.0
        request.yaw = 0.0
        request.kin_name = "ik"

        future = self.ik_client.call_async(request)
        rclpy.spin_until_future_complete(self.node, future, timeout_sec=timeout_sec)
        if not future.done() or future.result() is None:
            raise RuntimeError("IK service timed out or returned no response")

        response = future.result()
        joints = [
            response.joint1,
            response.joint2,
            response.joint3,
            response.joint4,
            response.joint5,
        ]
        if not all(math.isfinite(value) for value in joints):
            raise MotionSafetyError("IK returned a non-finite joint value")

        # The supplied solver occasionally places joint3 slightly below zero.
        # Keep the course compensation, then validate before touching hardware.
        if joints[2] < 0:
            joints[1] += joints[2] / 2
            joints[3] += joints[2] * 3 / 4
            joints[2] = 0.0
        return self.motion.validate_ik_joints(joints)

    def sort_detection(self, detection):
        self.node.get_logger().info(
            f"sorting {detection.name} at pixel={detection.center_px}, arm={detection.arm_xy}"
        )
        joints = self.request_ik(detection.arm_xy)
        self.motion.arm_run(detection.name, joints)


# Compatibility with the class name used by the course material.
garbage_identify = GarbageIdentifier

