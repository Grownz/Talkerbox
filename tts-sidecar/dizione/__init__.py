"""dizione (German edition): pure-NumPy German text-to-phonemes for tiny-voca-de."""

from . import symbols
from .engine import Phonemizer, default_directory

VERSION = 6  # German IPA front-end version 5
_default = None


def default():
    global _default
    if _default is None:
        _default = Phonemizer()
    return _default


def pieces(text):
    return default().pieces(text)


def phonemize(text):
    return default().phonemize(text)


def identity():
    return default().identity()
