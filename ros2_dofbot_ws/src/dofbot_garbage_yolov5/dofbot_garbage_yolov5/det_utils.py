"""YOLOv5 image resizing, box scaling, and non-maximum suppression helpers."""

import time

import cv2
import numpy as np
import torch
import torchvision


def letterbox(
    image,
    new_shape=(640, 640),
    color=(114, 114, 114),
    auto=False,
    scale_fill=False,
    scale_up=True,
):
    """Resize and pad an image while preserving its aspect ratio."""
    shape = image.shape[:2]
    if isinstance(new_shape, int):
        new_shape = (new_shape, new_shape)

    ratio = min(new_shape[0] / shape[0], new_shape[1] / shape[1])
    if not scale_up:
        ratio = min(ratio, 1.0)

    new_unpadded = (int(round(shape[1] * ratio)), int(round(shape[0] * ratio)))
    pad_w = new_shape[1] - new_unpadded[0]
    pad_h = new_shape[0] - new_unpadded[1]

    if auto:
        pad_w, pad_h = np.mod(pad_w, 64), np.mod(pad_h, 64)
    elif scale_fill:
        pad_w, pad_h = 0.0, 0.0
        new_unpadded = (new_shape[1], new_shape[0])
        ratio = (new_shape[1] / shape[1], new_shape[0] / shape[0])
    else:
        ratio = (ratio, ratio)

    pad_w /= 2
    pad_h /= 2
    if shape[::-1] != new_unpadded:
        image = cv2.resize(image, new_unpadded, interpolation=cv2.INTER_LINEAR)

    top = int(round(pad_h - 0.1))
    bottom = int(round(pad_h + 0.1))
    left = int(round(pad_w - 0.1))
    right = int(round(pad_w + 0.1))
    image = cv2.copyMakeBorder(
        image, top, bottom, left, right, cv2.BORDER_CONSTANT, value=color
    )
    return image, ratio, (pad_w, pad_h)


def xywh2xyxy(boxes):
    """Convert boxes from centre-width-height to corner coordinates."""
    converted = boxes.clone() if isinstance(boxes, torch.Tensor) else np.copy(boxes)
    converted[:, 0] = boxes[:, 0] - boxes[:, 2] / 2
    converted[:, 1] = boxes[:, 1] - boxes[:, 3] / 2
    converted[:, 2] = boxes[:, 0] + boxes[:, 2] / 2
    converted[:, 3] = boxes[:, 1] + boxes[:, 3] / 2
    return converted


def xyxy2xywh(boxes):
    """Convert boxes from corner coordinates to centre-width-height."""
    converted = boxes.clone() if isinstance(boxes, torch.Tensor) else np.copy(boxes)
    converted[:, 0] = (boxes[:, 0] + boxes[:, 2]) / 2
    converted[:, 1] = (boxes[:, 1] + boxes[:, 3]) / 2
    converted[:, 2] = boxes[:, 2] - boxes[:, 0]
    converted[:, 3] = boxes[:, 3] - boxes[:, 1]
    return converted


def non_max_suppression(
    prediction,
    conf_threshold=0.4,
    iou_threshold=0.5,
    classes=None,
    agnostic=False,
    max_detections=100,
):
    """Apply class-aware NMS to a YOLOv5 output tensor."""
    if isinstance(prediction, (list, tuple)):
        prediction = prediction[0]
    if prediction.ndim == 2:
        prediction = prediction.unsqueeze(0)

    if not 0 <= conf_threshold <= 1:
        raise ValueError("conf_threshold must be in [0, 1]")
    if not 0 <= iou_threshold <= 1:
        raise ValueError("iou_threshold must be in [0, 1]")

    batch_size = prediction.shape[0]
    class_count = prediction.shape[2] - 5
    candidates = prediction[..., 4] > conf_threshold
    outputs = [torch.zeros((0, 6), device=prediction.device) for _ in range(batch_size)]
    start = time.time()

    for image_index, rows in enumerate(prediction):
        rows = rows[candidates[image_index]]
        if not rows.shape[0]:
            continue

        rows[:, 5:] *= rows[:, 4:5]
        boxes = xywh2xyxy(rows[:, :4])
        confidence, class_index = rows[:, 5 : 5 + class_count].max(1, keepdim=True)
        rows = torch.cat((boxes, confidence, class_index.float()), 1)
        rows = rows[confidence.view(-1) > conf_threshold]
        if classes is not None:
            allowed = torch.tensor(classes, device=rows.device)
            rows = rows[(rows[:, 5:6] == allowed).any(1)]
        if not rows.shape[0]:
            continue

        rows = rows[rows[:, 4].argsort(descending=True)]
        class_offset = rows[:, 5:6] * (0 if agnostic else 7680)
        keep = torchvision.ops.nms(
            rows[:, :4] + class_offset, rows[:, 4], iou_threshold
        )[:max_detections]
        outputs[image_index] = rows[keep]

        if time.time() - start > 1.0:
            break

    return outputs


def clip_coords(boxes, shape):
    """Clamp xyxy coordinates to an image shape."""
    boxes[:, 0].clamp_(0, shape[1])
    boxes[:, 1].clamp_(0, shape[0])
    boxes[:, 2].clamp_(0, shape[1])
    boxes[:, 3].clamp_(0, shape[0])


def scale_coords(input_shape, coords, original_shape, ratio_pad=None):
    """Scale xyxy coordinates from a letterboxed image to the source image."""
    if ratio_pad is None:
        gain = min(input_shape[0] / original_shape[0], input_shape[1] / original_shape[1])
        pad = (
            (input_shape[1] - original_shape[1] * gain) / 2,
            (input_shape[0] - original_shape[0] * gain) / 2,
        )
    else:
        gain = ratio_pad[0][0]
        pad = ratio_pad[1]

    coords[:, [0, 2]] -= pad[0]
    coords[:, [1, 3]] -= pad[1]
    coords[:, :4] /= gain
    clip_coords(coords, original_shape)
    return coords

