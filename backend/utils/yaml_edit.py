"""Change values in a YAML document without rewriting the rest of it (#11623).

``yaml.safe_dump`` of a loaded file drops every comment and reflows the text.
:func:`update_yaml_text` instead uses PyYAML's source positions to splice only
the changed entries into the original text. Comments inside a replaced or
removed entry are kept on their own lines, and the result is re-parsed so a
document that cannot be edited safely raises rather than being written.
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any, Dict, List, Tuple

import yaml
from yaml.nodes import MappingNode, Node, ScalarNode, SequenceNode

_NO_WRAP = 2**31
_COMMENT = re.compile(r"#[^\r\n]*")
_Pair = Tuple[ScalarNode, Node]


class YamlEditError(ValueError):
    """The requested change cannot be made without damaging the document."""


def same_value(left: Any, right: Any) -> bool:
    """Equality that tells ``True`` from ``1`` and ``1`` from ``1.0``."""
    if type(left) is not type(right):
        return False
    if isinstance(left, dict):
        return left.keys() == right.keys() and all(same_value(v, right[k]) for k, v in left.items())
    if isinstance(left, list):
        return len(left) == len(right) and all(map(same_value, left, right))
    return left == right


def _dump_block(value: Any) -> List[str]:
    text = yaml.safe_dump(value, default_flow_style=False, sort_keys=False, allow_unicode=True, width=_NO_WRAP)
    return text.rstrip("\n").split("\n")


def _dump_inline(value: Any, quote: str | None = None) -> str:
    """Render a scalar, or an empty or flow-style collection, on one line."""
    if isinstance(value, (dict, list)):
        return yaml.safe_dump(value, default_flow_style=True, sort_keys=False, allow_unicode=True, width=_NO_WRAP)[:-1]
    if isinstance(value, str) and (quote or "\n" in value):
        style = '"' if "\n" in value else quote
        return yaml.safe_dump(value, default_style=style, allow_unicode=True, width=_NO_WRAP).rstrip("\n")
    dumped = yaml.safe_dump({"k": value}, default_flow_style=False, allow_unicode=True, width=_NO_WRAP)
    return dumped[len("k: ") :].rstrip("\n")


def _is_block(node: Node) -> bool:
    return isinstance(node, (MappingNode, SequenceNode)) and not node.flow_style


def write_yaml_preserving(path: Path, data: Dict[str, Any]) -> None:
    """Save ``data`` to ``path``, keeping the existing file's comments and layout."""
    text = ""
    if path.exists():
        with path.open("r", encoding="utf-8", newline="") as fh:
            text = fh.read()
    # Built in full before the file is opened for writing.
    updated = update_yaml_text(text, data)
    with path.open("w", encoding="utf-8", newline="") as fh:
        fh.write(updated)


class _Editor:
    def __init__(self, text: str) -> None:
        self.text = text
        self.newline = "\r\n" if "\r\n" in text else "\n"
        self.edits: List[Tuple[int, int, str]] = []
        tokens = list(yaml.scan(text, Loader=yaml.SafeLoader))
        # Whatever lies between two tokens is only whitespace and comments.
        gaps = zip(tokens, tokens[1:])
        self.comments = [
            (match.start(), match.group())
            for before, after in gaps
            for match in _COMMENT.finditer(text, before.end_mark.index, after.start_mark.index)
        ]

    def line_start(self, index: int) -> int:
        return self.text.rfind("\n", 0, index) + 1

    def line_end(self, index: int) -> int:
        """Index just past the newline that ends the line holding ``index - 1``."""
        found = self.text.find("\n", max(index - 1, 0))
        return len(self.text) if found < 0 else found + 1

    def colon_end(self, key: Node) -> int:
        return self.text.index(":", key.end_mark.index) + 1

    def content_end(self, node: Node) -> int:
        """Where the node's own text stops (block end marks run past comments)."""
        if _is_block(node) and node.value:
            last = node.value[-1]
            return self.pair_end(*last) if isinstance(node, MappingNode) else self.content_end(last)
        end = node.end_mark.index
        while end > node.start_mark.index and self.text[end - 1].isspace():
            end -= 1
        return end

    def pair_end(self, key: Node, value: Node) -> int:
        is_empty = isinstance(value, ScalarNode) and value.start_mark.index == value.end_mark.index
        return self.colon_end(key) if is_empty else self.content_end(value)

    def comment_lines(self, start: int, end: int, column: int) -> str:
        found = [comment for index, comment in self.comments if start <= index < end]
        return "".join(f"{' ' * column}{comment}{self.newline}" for comment in found)

    def block(self, value: Any, column: int) -> str:
        return self.newline.join(" " * column + line for line in _dump_block(value))

    def keep_comments_above(self, key: Node, start: int, end: int) -> None:
        kept = self.comment_lines(start, end, key.start_mark.column)
        if kept:
            at = self.line_start(key.start_mark.index)
            self.edits.append((at, at, kept))

    def delete(self, key: Node, value: Node) -> None:
        start = self.line_start(key.start_mark.index)
        end = self.line_end(self.pair_end(key, value))
        self.edits.append((start, end, self.comment_lines(start, end, key.start_mark.column)))

    def replace(self, key: Node, node: Node, value: Any) -> None:
        end = self.pair_end(key, node)
        has_text = end > self.colon_end(key)
        is_collection = isinstance(value, (dict, list)) and bool(value)
        is_block_scalar = isinstance(node, ScalarNode) and node.style in ("|", ">")
        if has_text and not _is_block(node) and not is_block_scalar:
            flow = isinstance(node, (MappingNode, SequenceNode))
            if flow or not is_collection:
                quote = node.style if isinstance(node, ScalarNode) else None
                start = node.start_mark.index
                self.keep_comments_above(key, start, end)
                self.edits.append((start, end, _dump_inline(value, quote)))
                return
        same_kind = isinstance(node, MappingNode if isinstance(value, dict) else SequenceNode)
        if is_collection and _is_block(node) and same_kind:
            column = node.start_mark.column
            self.keep_comments_above(key, node.start_mark.index, end)
            self.edits.append((node.start_mark.index, end, self.block(value, column)[column:]))
            return
        start = self.colon_end(key)
        self.keep_comments_above(key, start, end)
        if is_collection:
            replacement = self.newline + self.block(value, key.start_mark.column + 2)
        else:
            replacement = " " + _dump_inline(value)
        self.edits.append((start, end, replacement))

    def insert(self, mapping: MappingNode, entries: Dict[Any, Any]) -> None:
        at = self.line_end(self.content_end(mapping))
        column = mapping.value[0][0].start_mark.column
        lead = "" if self.text[:at].endswith("\n") else self.newline
        self.edits.append((at, at, lead + self.block(entries, column) + self.newline))

    def update_mapping(self, node: MappingNode, old: Dict[Any, Any], new: Dict[Any, Any]) -> None:
        constructor = yaml.constructor.SafeConstructor()
        pairs: Dict[Any, _Pair] = {}
        for key, value in node.value:
            if key.tag != "tag:yaml.org,2002:merge":
                pairs[constructor.construct_object(key, deep=True)] = (key, value)
        for name, (key, value) in pairs.items():
            if name not in new:
                self.delete(key, value)
            elif not same_value(old[name], new[name]):
                self.update_entry(key, value, old[name], new[name])
        added = {k: v for k, v in new.items() if k not in pairs and not (k in old and same_value(old[k], v))}
        if added:
            self.insert(node, added)

    def update_entry(self, key: Node, node: Node, old: Any, new: Any) -> None:
        if isinstance(node, MappingNode) and not node.flow_style and isinstance(new, dict) and new:
            self.update_mapping(node, old, new)
        else:
            self.replace(key, node, new)

    def result(self) -> str:
        pieces: List[str] = []
        position = 0
        # A stable sort keeps a nested mapping's insertion ahead of its parent's.
        for start, end, replacement in sorted(self.edits, key=lambda edit: (edit[0], edit[1])):
            if start < position:
                raise YamlEditError("overlapping changes")
            pieces += [self.text[position:start], replacement]
            position = end
        return "".join(pieces) + self.text[position:]


def update_yaml_text(text: str, data: Dict[str, Any]) -> str:
    """Return ``text`` changed so that it loads as ``data``, touching nothing else."""
    root = yaml.compose(text, Loader=yaml.SafeLoader)
    if root is None:
        prefix = text if not text or text.endswith("\n") else f"{text}\n"
        return prefix + "\n".join(_dump_block(data)) + "\n"
    if not (isinstance(root, MappingNode) and not root.flow_style and data):
        if _COMMENT.search(text):
            raise YamlEditError("the document is not a block mapping, so its comments cannot be kept")
        return "\n".join(_dump_block(data)) + "\n"
    editor = _Editor(text)
    editor.update_mapping(root, yaml.safe_load(text), data)
    updated = editor.result()
    try:
        reloaded = yaml.safe_load(updated)
    except yaml.YAMLError as exc:
        raise YamlEditError("the edited document would no longer parse") from exc
    if reloaded != data:
        raise YamlEditError("the edited document would not hold the requested values")
    return updated
