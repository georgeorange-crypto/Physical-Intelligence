from dofbot_garbage_yolov5.wenet_asr import decode_ctc, load_vocab


def test_load_vocab_and_ctc_decode(tmp_path):
    vocab = tmp_path / "vocab.txt"
    vocab.write_text("<blank> 0\n你 1\n好 2\n<sos/eos> 3\n", encoding="utf-8")

    loaded = load_vocab(vocab)

    assert decode_ctc([0, 1, 1, 0, 2, 2, 3], loaded) == "你好"


def test_decode_ctc_keeps_repeat_after_blank():
    assert decode_ctc([1, 1, 0, 1], {0: "<blank>", 1: "哈"}) == "哈哈"
