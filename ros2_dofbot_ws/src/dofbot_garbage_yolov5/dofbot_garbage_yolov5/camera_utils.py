"""Camera pose and perspective-calibration helpers."""

import cv2
import numpy as np


def read_camera_xy(path):
    values = {}
    with open(path, encoding="utf-8") as config_file:
        for line in config_file:
            key, separator, value = line.partition("=")
            if separator:
                values[key.strip()] = value.strip()
    return [int(values["x"]), int(values["y"])]


def load_corners(path):
    points = np.fromfile(path, dtype=np.int32)
    if points.size != 8:
        raise ValueError(f"dp.bin must contain four int32 points, got {points.size} values")
    return points.reshape(4, 2)


def order_corners(points):
    points = np.asarray(points, dtype=np.float32)
    sums = points.sum(axis=1)
    differences = np.diff(points, axis=1).reshape(-1)
    return np.float32(
        [
            points[np.argmin(sums)],
            points[np.argmax(differences)],
            points[np.argmax(sums)],
            points[np.argmin(differences)],
        ]
    )


def perspective_transform(image, points):
    source = order_corners(points)
    destination = np.float32([[0, 0], [0, 480], [640, 480], [640, 0]])
    matrix = cv2.getPerspectiveTransform(source, destination)
    return cv2.warpPerspective(image, matrix, (640, 480))

