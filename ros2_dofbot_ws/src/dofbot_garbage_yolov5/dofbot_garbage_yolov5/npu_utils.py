"""Ascend OM inference helpers for the block detector."""

import cv2
import numpy as np
import torch

from .det_utils import letterbox, non_max_suppression, scale_coords


def get_labels_from_txt(path):
    with open(path, encoding="utf-8") as label_file:
        labels = [line.strip() for line in label_file if line.strip()]
    if not labels:
        raise ValueError(f"No labels found in {path}")
    return {index: name for index, name in enumerate(labels)}


def preprocess_image(image_bgr, input_shape):
    image, scale_ratio, pad_size = letterbox(image_bgr, new_shape=input_shape)
    image = image[:, :, ::-1].transpose(2, 0, 1)
    image = np.ascontiguousarray(image, dtype=np.float16) / 255.0
    image = np.expand_dims(image, axis=0)
    return image, scale_ratio, pad_size


def draw_predictions(image, detections, labels):
    for x1, y1, x2, y2, confidence, class_id in detections:
        class_id = int(class_id)
        name = labels.get(class_id, f"class_{class_id}")
        cv2.rectangle(image, (int(x1), int(y1)), (int(x2), int(y2)), (0, 255, 0), 2)
        cv2.putText(
            image,
            f"{name} {confidence:.2f}",
            (int(x1), max(18, int(y1) - 6)),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.55,
            (0, 0, 255),
            2,
        )
    return image


def infer_image(image_bgr, model, labels, config):
    """Run OM inference and return Nx6 detections plus an annotated image."""
    tensor, ratio, padding = preprocess_image(image_bgr, config["input_shape"])
    raw_output = model.infer([tensor])[0]
    prediction = torch.as_tensor(raw_output)
    detections = non_max_suppression(
        prediction,
        conf_threshold=config["conf_threshold"],
        iou_threshold=config["iou_threshold"],
        max_detections=config.get("max_detections", 20),
    )[0]

    if detections.shape[0]:
        scale_coords(
            config["input_shape"],
            detections[:, :4],
            image_bgr.shape,
            ratio_pad=(ratio, padding),
        )
    result = detections.detach().cpu().numpy()
    annotated = draw_predictions(image_bgr.copy(), result, labels)
    return result, annotated

