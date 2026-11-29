from __future__ import annotations

import re


def _normalize_token(token: str) -> set[str]:
    variants = {token}
    no_dots = token.replace(".", "")
    no_commas = token.replace(",", "")
    digits_only = re.sub(r"[.,]", "", token)
    variants.update({no_dots, no_commas, digits_only})

    # Support decimal comma <-> dot equivalence (e.g. "12,5" <-> "12.5")
    # and whole-number floats like "10.0" <-> "10".
    decimal_match = re.fullmatch(r"(\d+)[.,](\d{1,2})", token)
    if decimal_match:
        whole, frac = decimal_match.group(1), decimal_match.group(2)
        variants.add(f"{whole}.{frac}")
        variants.add(f"{whole},{frac}")
        stripped_frac = frac.rstrip("0")
        if not stripped_frac:
            variants.add(whole)
        else:
            variants.add(f"{whole}.{stripped_frac}")
            variants.add(f"{whole},{stripped_frac}")

    for candidate in list(variants):
        if candidate.isdigit():
            variants.add(str(int(candidate)))
    return variants


def verify_answer(content: str, allowed_numbers: set[str], question: str) -> tuple[str, bool]:
    numbers = re.findall(r"\d[\d.,]*", content)
    question_numbers = set(re.findall(r"\d[\d.,]*", question))
    allowed: set[str] = set()
    for value in set(allowed_numbers) | question_numbers:
        for tok in re.findall(r"\d[\d.,]*", str(value)):
            allowed.update(_normalize_token(tok))

    verified = all(
        bool(_normalize_token(number) & allowed)
        for number in numbers
    )
    return content, verified
