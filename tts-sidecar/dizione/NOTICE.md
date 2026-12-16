# dizione (vendored)

German text-to-phonemes front-end of Kartoffel-TinyVoca-v0.1, by SebastianBodza.

- Source: https://huggingface.co/SebastianBodza/Kartoffel-TinyVoca-v0.1, folder `src/dizione`, revision
  `a7ba7dc2417b00ec6d0aea0f24835e9b35635ef9`.
- Licence: the repository is published under CC-BY-4.0 (https://creativecommons.org/licenses/by/4.0/). It has no
  licence file for `src/dizione`; a commit message there calls the front-end Apache-2.0. Both are permissive; the
  attribution given here satisfies either.
- Lexicon: the pronunciation lexicon (`built/lexicon.tsv`, not included here) is, according to comments in the code
  (`engine.py`, `convert.py`), built from German Wiktionary and WikiPron data. Wiktionary text is licensed CC BY-SA 4.0 and
  GFDL (https://en.wiktionary.org/wiki/Wiktionary:Copyrights). The model repository labels everything CC-BY-4.0 and names no
  data source, so the terms of the lexicon are unverified. Talkerbox does not redistribute it: the app downloads it
  unchanged from the model repository on request.
- Changes: only a subset is included, unmodified: the runtime modules (`__init__`, `engine`, `g2p`, `convert`,
  `morphology`, `normalize`, `sentence`, `symbols`, `tables`) and `data/*.txt`. Not included: `align.py`,
  `homographs.py`, `__main__.py` and the `built/` data. The app downloads `built/lexicon.tsv`, `case_lexicon.tsv`,
  `g2p.npz` and `g2p.json` from the same revision on request; the sidecar passes their folder to `Phonemizer`.
