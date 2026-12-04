"""Run one reader inside the interpreter that can actually run it.

MolScribe and DECIMER each need their own dependency tree (one wants torch plus
albumentations 1.4, the other pins TensorFlow 2.15 / Keras 2). Rather than poison
the main interpreter, each engine gets a venv and this worker is executed by that
venv: the CLI stays on one Python, the engines do not.

Protocol: argv in, one JSON line on stdout, nothing else on stdout. One image or
many -- a batch loads the model once, which is the difference between 3 s and
40 s per picture. Usage:

    <engine python> ocr_workers.py --engine molscribe --image a.png --image b.png
"""

import argparse
import json
import sys


def _bridge_molscribe_onmt() -> bool:
    """MolScribe was written against OpenNMT-py 2.x.

    That version's MultiHeadedAttention took `layer_cache` and `step` for
    stepwise decoding. 3.x dropped both and always recomputes the attention over
    the whole sequence: correct, only slower. So the two keywords are dropped
    here instead of pinning a two-year-old tokenizer stack that no longer
    installs on this Python.
    """
    try:
        from onmt.modules import MultiHeadedAttention
    except Exception:
        return False
    if getattr(MultiHeadedAttention.forward, "_chem_shim", False):
        return True
    import inspect
    original = MultiHeadedAttention.forward
    if "layer_cache" in inspect.signature(original).parameters:
        # Native OpenNMT-py 2.x: the API MolScribe was written for. Bridging it
        # would rewrite a 3-D mask into 4-D and silently corrupt decoding.
        return True
    allowed = set(inspect.signature(original).parameters)

    def forward(*args, **kwargs):
        # Filter rather than blacklist: 2.x passed layer_cache, step, attn_type;
        # a future version may pass something else again.
        accepted = {key: value for key, value in kwargs.items()
                    if key in allowed}
        # 2.x masks were (batch, 1, len) or (batch, len); 3.x expands straight to
        # four dimensions and dies with "expanded size (-1) is not allowed in a
        # leading, non-existing dimension 0" on anything smaller.
        mask = accepted.get("mask")
        if mask is not None and hasattr(mask, "dim"):
            if mask.dim() == 2:
                accepted["mask"] = mask.unsqueeze(1).unsqueeze(2)
            elif mask.dim() == 3:
                accepted["mask"] = mask.unsqueeze(1)
        return original(*args, **accepted)

    forward._chem_shim = True
    MultiHeadedAttention.forward = forward
    return True


def load_molscribe(model_path: str, device: str):
    import torch
    from molscribe import MolScribe
    _bridge_molscribe_onmt()
    return MolScribe(model_path, device=torch.device(device))


def molscribe_one(net, image: str) -> dict:
    # cv2.imread inside predict_image_file returns None for non-ASCII paths on
    # Windows. Decode with PIL and hand over a BGR array instead.
    import numpy as np
    from PIL import Image
    with Image.open(image) as handle:
        array = np.array(handle.convert("RGB"))[:, :, ::-1].copy()
    answer = net.predict_images([array], batch_size=1,
                                return_confidence=True)[0] or {}
    return {"smiles": answer.get("smiles") or "",
            "confidence": answer.get("confidence"),
            "molfile": answer.get("molfile") or ""}


def decimer_one(image: str, hand_drawn: bool = False) -> dict:
    """DECIMER ships two checkpoints: the printed-structure one and the
    hand-drawn one. Both are loaded at import time, so switching is free."""
    from DECIMER import predict_SMILES
    return {"smiles": predict_SMILES(image, hand_drawn=hand_drawn) or ""}


def main() -> int:
    parser = argparse.ArgumentParser(description="single-engine OCR worker")
    parser.add_argument("--engine", required=True,
                        choices=["molscribe", "decimer"])
    parser.add_argument("--image", action="append", default=[])
    parser.add_argument("--model", default="")
    parser.add_argument("--device", default="cpu")
    parser.add_argument("--hand-drawn", action="store_true")
    args = parser.parse_args()
    if not args.image:
        sys.stdout.write(json.dumps({"ok": False, "error": "no image"}) + "\n")
        return 2
    results = []
    try:
        net = None
        if args.engine == "molscribe":
            net = load_molscribe(args.model, args.device)
        for image in args.image:
            try:
                payload = (molscribe_one(net, image) if net
                           else decimer_one(image, hand_drawn=args.hand_drawn))
                payload["image"] = image
                payload["ok"] = True
            except Exception as exc:
                payload = {"ok": False, "image": image,
                           "error": "%s: %s" % (type(exc).__name__, exc)}
            results.append(payload)
    except Exception as exc:
        sys.stdout.write(json.dumps({"ok": False, "error": "%s: %s" % (
            type(exc).__name__, exc)}) + "\n")
        return 1
    sys.stdout.write(json.dumps({"ok": True, "results": results}) + "\n")
    return 0


if __name__ == '__main__':
    sys.exit(main())
