"""WeNet offline speech recognition on an Ascend OM model."""

from pathlib import Path
import time
import wave

import numpy as np


BLANK_ID = 0
SAMPLE_RATE = 16000
FEATURE_DIM = 80


def load_vocab(path):
    """Load a WeNet token-to-id text file as an id-to-token mapping."""
    vocabulary = {}
    with Path(path).open("r", encoding="utf-8") as stream:
        for line_number, raw_line in enumerate(stream, 1):
            line = raw_line.rstrip("\r\n")
            if not line:
                continue
            try:
                token, raw_id = line.rsplit(maxsplit=1)
                vocabulary[int(raw_id)] = token
            except (ValueError, IndexError) as error:
                raise ValueError(
                    "Invalid vocabulary entry at line {}: {!r}".format(
                        line_number, line
                    )
                ) from error
    if not vocabulary:
        raise ValueError("The WeNet vocabulary is empty: {}".format(path))
    return vocabulary


def decode_ctc(sequence, vocabulary, blank_id=BLANK_ID):
    """Collapse adjacent CTC repeats and map token ids to readable text."""
    tokens = []
    previous = None
    for raw_token_id in sequence:
        token_id = int(raw_token_id)
        if token_id != previous and token_id != blank_id:
            token = vocabulary.get(token_id, "")
            if token not in ("<blank>", "<sos/eos>", "<sos>", "<eos>"):
                tokens.append(token)
        previous = token_id
    return "".join(tokens).replace("▁", " ").strip()


def _import_audio_dependencies():
    try:
        import torch
        import torchaudio
        import torchaudio.compliance.kaldi as kaldi
    except ImportError as error:
        raise RuntimeError(
            "WeNet preprocessing requires torch and torchaudio in the active "
            "ros-arm-env environment"
        ) from error
    return torch, torchaudio, kaldi


def compute_fbank(waveform, sample_rate):
    """Extract the 80-bin Kaldi FBank features used by the WeNet model."""
    _, _, kaldi = _import_audio_dependencies()
    return kaldi.fbank(
        waveform * (1 << 15),
        num_mel_bins=FEATURE_DIM,
        frame_length=25,
        frame_shift=10,
        dither=0.0,
        energy_floor=0.0,
        sample_frequency=sample_rate,
        window_type="povey",
    )


def load_and_resample_audio(path, target_rate=SAMPLE_RATE):
    """Load a PCM WAV file, down-mix it to mono and resample it."""
    torch, torchaudio, _ = _import_audio_dependencies()
    with wave.open(str(path), "rb") as stream:
        channel_count = stream.getnchannels()
        sample_width = stream.getsampwidth()
        sample_rate = stream.getframerate()
        frame_count = stream.getnframes()
        raw_audio = stream.readframes(frame_count)

    if sample_width == 1:
        samples = (np.frombuffer(raw_audio, dtype=np.uint8).astype(np.float32) - 128.0) / 128.0
    elif sample_width == 2:
        samples = np.frombuffer(raw_audio, dtype="<i2").astype(np.float32) / 32768.0
    elif sample_width == 4:
        samples = np.frombuffer(raw_audio, dtype="<i4").astype(np.float32) / 2147483648.0
    else:
        raise ValueError(
            "Unsupported PCM WAV sample width: {} byte(s)".format(sample_width)
        )
    if samples.size == 0 or channel_count < 1:
        raise ValueError("Audio contains no samples: {}".format(path))
    samples = samples.reshape(-1, channel_count).mean(axis=1)
    waveform = torch.from_numpy(samples).unsqueeze(0)
    if sample_rate != target_rate:
        waveform = torchaudio.transforms.Resample(
            orig_freq=sample_rate,
            new_freq=target_rate,
        )(waveform)
        sample_rate = target_rate
    return waveform, sample_rate


def pad_features(feature, max_len):
    """Return a [1, max_len, 80] float32 input and its valid length."""
    feature_array = feature.detach().cpu().numpy().astype(np.float32, copy=False)
    if feature_array.ndim != 2 or feature_array.shape[1] != FEATURE_DIM:
        raise ValueError(
            "Expected FBank features shaped [frames, {}], got {}".format(
                FEATURE_DIM, tuple(feature_array.shape)
            )
        )
    valid_length = min(int(feature_array.shape[0]), int(max_len))
    padded = np.zeros((1, int(max_len), FEATURE_DIM), dtype=np.float32)
    padded[0, :valid_length] = feature_array[:valid_length]
    lengths = np.asarray([valid_length], dtype=np.int32)
    return padded, lengths


class WeNetASR:
    """Load the course WeNet OM model and transcribe complete WAV files."""

    def __init__(self, model_path, vocab_path, device_id=0):
        model_path = Path(model_path)
        vocab_path = Path(vocab_path)
        if not model_path.is_file():
            raise FileNotFoundError("WeNet model not found: {}".format(model_path))
        if not vocab_path.is_file():
            raise FileNotFoundError("WeNet vocabulary not found: {}".format(vocab_path))

        try:
            from ais_bench.infer.interface import InferSession
        except ImportError as error:
            raise RuntimeError(
                "ais_bench is unavailable; activate ros-arm-env before running WeNet"
            ) from error

        self.model_path = model_path
        self.vocab_path = vocab_path
        self.vocabulary = load_vocab(vocab_path)
        self.model = InferSession(int(device_id), str(model_path))
        self.inputs = list(self.model.get_inputs())
        if len(self.inputs) < 2:
            raise RuntimeError("The WeNet OM model must expose two inputs")
        input_shape = list(self.inputs[0].shape)
        if len(input_shape) != 3 or int(input_shape[-1]) != FEATURE_DIM:
            raise RuntimeError(
                "Unexpected WeNet speech input shape: {}".format(input_shape)
            )
        self.max_len = int(input_shape[1])
        if self.max_len <= 0:
            raise RuntimeError(
                "This application requires a fixed-length WeNet OM input; got {}".format(
                    input_shape
                )
            )

    def preprocess(self, audio_path):
        audio_path = Path(audio_path)
        if not audio_path.is_file():
            raise FileNotFoundError("Audio file not found: {}".format(audio_path))
        waveform, sample_rate = load_and_resample_audio(audio_path)
        feature = compute_fbank(waveform, sample_rate)
        return pad_features(feature, self.max_len)

    def post_process(self, outputs):
        if len(outputs) < 5:
            raise RuntimeError(
                "Expected five WeNet outputs, received {}".format(len(outputs))
            )
        encoder_out_lens = np.asarray(outputs[1]).reshape(-1)
        beam_log_probs_idx = np.asarray(outputs[4])
        if beam_log_probs_idx.ndim != 3 or beam_log_probs_idx.shape[2] < 1:
            raise RuntimeError(
                "Unexpected beam index shape: {}".format(beam_log_probs_idx.shape)
            )
        valid_length = min(
            int(encoder_out_lens[0]),
            int(beam_log_probs_idx.shape[1]),
        )
        best_path = beam_log_probs_idx[0, :valid_length, 0]
        return decode_ctc(best_path, self.vocabulary)

    def transcribe(self, audio_path):
        started = time.monotonic()
        speech, speech_lengths = self.preprocess(audio_path)
        outputs = self.model.infer([speech, speech_lengths])
        text = self.post_process(outputs)
        return {
            "text": text,
            "audio": str(Path(audio_path).name),
            "feature_frames": int(speech_lengths[0]),
            "elapsed_ms": int((time.monotonic() - started) * 1000),
        }

