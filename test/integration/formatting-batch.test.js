const { describe, beforeEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { Point, Range, TextBuffer } = require("lumine");
const createBatch = require("../../lib/formatting-batch");

describe("IPython formatting batches", () => {
  beforeEach(() => {});
  const block = (row, text, restore = (value) => value) => ({
    range: new Range([row, 0], [row + 1, 0]),
    text,
    restore,
  });
  const options = (source = "") => ({ source, isCurrent: () => true });
  function prefix(batch) {
    return batch.text.match(/^# (__lumine_ipy_batch_[0-9]+_)begin_0/)[1];
  }

  it("uses a single body directly without adding synthetic statements or comments", async () => {
    const body = block(0, '"""Module documentation."""\nfrom __future__ import annotations\n');
    const batch = await createBatch([body], options(body.text));
    assert.equal(batch.text, body.text);
    assert.deepEqual(batch.restore(body.text), [{ range: body.range, text: body.text }]);
  });

  it("joins 1000 bodies with comments and restores every original range", async () => {
    const blocks = Array.from({ length: 1000 }, (_, index) =>
      block(index * 3, `value_${index}=1\n`),
    );
    const batch = await createBatch(blocks, options(blocks.map((body) => body.text).join("")));
    const restored = batch.restore(batch.text.replaceAll("=1", " = 1"));
    assert.equal(restored.length, 1000);
    for (let index = 0; index < blocks.length; index++) {
      assert.deepEqual(restored[index].range, blocks[index].range);
      assert.equal(restored[index].text, `value_${index} = 1\n`);
    }
    assert.doesNotMatch(batch.text, /__lumine_ipy_batch_[0-9]+_.*\(/);
  });

  it("preserves module docstrings and future-import placement between bodies", async () => {
    const blocks = [
      block(0, '"""A module docstring."""\n'),
      block(3, "from __future__ import annotations\n"),
    ];
    const batch = await createBatch(blocks, options());
    assert.deepEqual(
      batch.text.split("\n").filter((line) => line && !line.startsWith("# ")),
      ['"""A module docstring."""', "from __future__ import annotations"],
    );
    assert.deepEqual(
      batch.restore(batch.text),
      blocks.map(({ range, text }) => ({ range, text })),
    );
  });

  it("selects intersecting bodies and does not include protected source", async () => {
    const blocks = [block(1, "first=1\n"), block(10, "last=1\n")];
    const batch = await createBatch(blocks, {
      ...options("# %% [raw]\nopaque <bytes>\n"),
      range: blocks[1].range,
    });
    assert.equal(batch.text, blocks[1].text);
    assert.ok(!batch.text.includes("opaque"));
    assert.deepEqual(batch.restore("last = 1\n"), [{ range: blocks[1].range, text: "last = 1\n" }]);
  });

  it("avoids delimiters already present anywhere in the source", async () => {
    const blocks = [block(0, "x=1\n"), block(3, "y=1\n")];
    const first = await createBatch(blocks, options());
    const number = Number(prefix(first).match(/[0-9]+/)[0]);
    const collision = `__lumine_ipy_batch_${number + 1}_`;
    const batch = await createBatch(blocks, options(`raw source ${collision}begin_0`));
    assert.notEqual(prefix(batch), collision);
    assert.equal(batch.restore(batch.text).length, 2);
  });

  it("rejects missing, repeated, reordered and malformed delimiter comments atomically", async () => {
    const blocks = [block(0, "x=1\n"), block(3, "y=1\n")];
    const batch = await createBatch(blocks, options());
    const token = prefix(batch);
    const begin = `# ${token}begin_0\n`;
    for (const formatted of [
      batch.text.replace(begin, ""),
      batch.text.replace(begin, begin + begin),
      batch.text.replace("begin_0", "begin_1"),
      batch.text.replace(begin, `  ${begin}`),
      batch.text.replace(begin, begin.trimEnd() + " changed\n"),
      `unexpected = 1\n${batch.text}`,
    ])
      assert.equal(batch.restore(formatted), null);
  });

  it("rejects delimiters inside strings, f-string fields, brackets and continued lines", async () => {
    const batch = await createBatch([block(0, "x=1\n"), block(3, "y=1\n")], options());
    for (const formatted of [
      `"""\n${batch.text}"""\n`,
      `f"""{\n${batch.text}value\n}"""\n`,
      `(\n${batch.text})\n`,
      `value = \\\n${batch.text}`,
    ])
      assert.equal(batch.restore(formatted), null);
  });

  it("accepts closed strings and modern same-quote f-string expressions in bodies", async () => {
    const first = 'value = f"{ "quoted" }"\n';
    const second = 'value = f"""{f"{ "nested" }"!s:>{width}}"""\n';
    const batch = await createBatch([block(0, first), block(3, second)], options());
    assert.deepEqual(
      batch.restore(batch.text).map((item) => item.text),
      [first, second],
    );
  });

  it("restores single-quoted strings with escaped CRLF and LF line continuations", async () => {
    const first = "value = 'a\\\r\nb'\r\n";
    const second = "value = 'a\\\nb'\n";
    const batch = await createBatch([block(0, first), block(3, second)], options());
    assert.deepEqual(
      batch.restore(batch.text).map((item) => item.text),
      [first, second],
    );
  });

  it("returns no partial bodies when restoration fails or source becomes stale", async () => {
    let current = true;
    const batch = await createBatch([block(0, "x=1\n"), block(3, "y=1\n", () => null)], {
      source: "",
      isCurrent: () => current,
    });
    assert.equal(batch.restore(batch.text), null);
    current = false;
    assert.equal(batch.restore(batch.text), null);
    assert.equal(
      await createBatch([block(0, "x=1\n")], { source: "", isCurrent: () => current }),
      null,
    );
    assert.equal(await createBatch([], options()), null);
  });

  it("builds a 1000-body edit plan using one scratch buffer and one native diff", async (t) => {
    const source = Array.from(
      { length: 1000 },
      (_, index) => `# %% Cell ${index}\nvalue_${index}=1\n`,
    ).join("");
    const bodies = Array.from({ length: 1000 }, (_, index) =>
      block(index * 2 + 1, `value_${index}=1\n`),
    );
    const batch = await createBatch(bodies, options(source));
    const checkpoints = t.mock.method(TextBuffer.prototype, "createCheckpoint");
    const diffs = t.mock.method(TextBuffer.prototype, "getChangesToText");
    const mutations = t.mock.method(TextBuffer.prototype, "setTextViaDiff");
    const destroyed = t.mock.method(TextBuffer.prototype, "destroy");
    const plan = await batch.getEditPlan(batch.text.replaceAll("=1", " = 1"));
    assert.equal(plan.text, source.replaceAll("=1", " = 1"));
    assert.equal(plan.fallback, false);
    assert.equal(checkpoints.mock.callCount(), 0);
    assert.equal(diffs.mock.callCount(), 1);
    assert.equal(mutations.mock.callCount(), 0);
    assert.equal(destroyed.mock.callCount(), 1);
    const apply = new TextBuffer({ text: source });
    try {
      for (const edit of [...plan.edits].sort((a, b) => b.oldRange.start.compare(a.oldRange.start)))
        apply.setTextInRange(edit.oldRange, edit.newText, { normalizeLineEndings: false });
      assert.equal(apply.getText(), plan.text);
    } finally {
      apply.destroy();
    }
  });

  it("prepares 1000 Python-only bodies without a native diff or scratch mutation", async (t) => {
    const source = Array.from(
      { length: 1000 },
      (_, index) => `#%% Cell ${index}\nvalue_${index}=1\n`,
    ).join("");
    const blocks = Array.from({ length: 1000 }, (_, index) =>
      block(index * 2 + 1, `value_${index}=1\n`),
    );
    const batch = await createBatch(blocks, { ...options(source), allowWholeDocument: true });
    const diff = t.mock.method(TextBuffer.prototype, "getChangesToText");
    const mutation = t.mock.method(TextBuffer.prototype, "setText");
    const constructed = t.mock.method(TextBuffer.prototype, "setHistoryProvider");
    const indices = t.mock.method(TextBuffer.prototype, "characterIndexForPosition");
    const positions = t.mock.method(TextBuffer.prototype, "positionForCharacterIndex");
    const plan = await batch.getEditPlan(batch.text.replaceAll("=1", " = 1"), [new Point(0, 0)]);
    assert.equal(diff.mock.callCount(), 0);
    assert.equal(mutation.mock.callCount(), 0);
    assert.equal(constructed.mock.callCount(), 0);
    assert.equal(indices.mock.callCount(), 0);
    assert.equal(positions.mock.callCount(), 0);
    assert.equal(plan.edits.length, 1000);
    assert.equal(plan.replaceWholeDocument, true);
    assert.equal(plan.text, source.replaceAll("=1", " = 1"));
    assert.equal(
      plan.edits.every((edit) => edit.oldRange.start.row % 2 === 1),
      true,
    );
  });

  it("refines only changed Python bodies containing a selection endpoint", async (t) => {
    const source = "#%% One\nfirst=1; middle=2\n#%% Two\nother=3; last=4\n";
    const batch = await createBatch(
      [block(1, "first=1; middle=2\n"), block(3, "other=3; last=4\n")],
      { ...options(source), allowWholeDocument: true },
    );
    const diff = t.mock.method(TextBuffer.prototype, "getChangesToText");
    const plan = await batch.getEditPlan(batch.text.replaceAll("=", " = "), [
      new Point(1, 10),
      new Point(1, 16),
    ]);
    assert.equal(diff.mock.callCount(), 1);
    assert.equal(plan.edits.filter((edit) => edit.oldRange.start.row === 1).length, 4);
    assert.equal(plan.edits.filter((edit) => edit.oldRange.start.row === 3).length, 1);
    assert.equal(plan.text, source.replaceAll("=", " = "));
  });

  it("returns original bytes and no edits for a current validated identity result", async (t) => {
    const source = "#%% Code\r\nvalue = 1\r\n";
    const body = block(1, "value = 1\r\n");
    const restore = t.mock.method(body, "restore");
    let current = true;
    const batch = await createBatch([body], {
      source,
      allowWholeDocument: true,
      isCurrent: () => current,
    });
    const result = await batch.getEditPlan(batch.text);
    assert.equal(restore.mock.callCount(), 1);
    assert.equal(result.text, source);
    assert.deepEqual(result.edits, []);
    current = false;
    assert.equal(await batch.getEditPlan(batch.text), null);
  });

  it("uses complete canonical Python input with exact header restoration and one-module semantics", async () => {
    const source = "# %% One\r\nfirst=1\r\n# %% Two\r\nlast=2\r\n";
    const bodies = [block(1, "first=1\r\n"), block(3, "last=2\r\n")];
    const geometry = bodies.map((body) => ({
      range: body.range,
      start: source.indexOf(body.text),
      end: source.indexOf(body.text) + body.text.length,
    }));
    const batch = await createBatch(bodies, {
      ...options(source),
      allowWholeDocument: true,
      sourceGeometry: geometry,
    });
    assert.equal(batch.text, source);
    const formatted = source.replaceAll("=", " = ").replaceAll("\r\n", "\n");
    const plan = await batch.getEditPlan(formatted);
    assert.equal(plan.text, "# %% One\r\nfirst = 1\n# %% Two\r\nlast = 2\n");
    assert.equal(
      plan.edits.every((edit) => [1, 3].includes(edit.oldRange.start.row)),
      true,
    );
    for (const unsafe of [
      formatted.replace("# %% One", "# %% Changed"),
      formatted.replace("# %% One", "#%% One"),
      formatted.replace("# %% Two\n", ""),
      formatted.replace("# %% Two", "# %% Added\n# %% Two"),
      formatted.replace("# %% One", "# %% Two").replace(/# %% Two(?=\nlast)/, "# %% One"),
    ])
      assert.equal(await batch.getEditPlan(unsafe), null);
  });

  it("keeps noncanonical, duplicate, opaque and synthetic cases on the existing fenced path", async () => {
    for (const markers of [
      ["#%% One", "#%% Two"],
      ["# %% Same", "# %% Same"],
    ]) {
      const source = `${markers[0]}\nfirst=1\n${markers[1]}\nlast=2\n`;
      const bodies = [block(1, "first=1\n"), block(3, "last=2\n")];
      const geometry = bodies.map((body) => ({
        range: body.range,
        start: source.indexOf(body.text),
        end: source.indexOf(body.text) + body.text.length,
      }));
      const batch = await createBatch(bodies, {
        ...options(source),
        allowWholeDocument: true,
        sourceGeometry: geometry,
      });
      assert.ok(batch.text.includes("__lumine_ipy_batch_"));
    }
    const source = "# %% One\nfirst=1\n# %% Two\n%pwd\n";
    const bodies = [block(1, "first=1\n"), block(3, "synthetic_command()\n")];
    const geometry = [
      { range: bodies[0].range, start: source.indexOf("first=1"), end: source.indexOf("# %% Two") },
      { range: bodies[1].range, start: source.indexOf("%pwd"), end: source.length },
    ];
    assert.ok(
      (
        await createBatch(bodies, {
          ...options(source),
          allowWholeDocument: true,
          sourceGeometry: geometry,
        })
      ).text.includes("__lumine_ipy_batch_"),
    );
    assert.ok(
      (await createBatch(bodies, { ...options(source), sourceGeometry: geometry })).text.includes(
        "__lumine_ipy_batch_",
      ),
    );
  });

  it("reuses the PEP701 lexer for host headers and ignores marker text inside bodies", async () => {
    const before =
      'value = f"""{f"{ "nested" }"!s:>{width}}\n# %% Quoted\n"""\nitems = [\n# %% Bracket\n1,\n]\nvalue = \\\n# %% Continued\n1\n';
    const header = "# %% One\n",
      middle = "# %% Two\n",
      after = "last=2\n";
    const source = header + before + middle + after;
    const buffer = new TextBuffer({ text: source });
    try {
      const bodies = [
        {
          range: new Range([1, 0], buffer.positionForCharacterIndex(header.length + before.length)),
          text: before,
          restore: (text) => text,
        },
        {
          range: new Range(
            buffer.positionForCharacterIndex(source.length - after.length),
            buffer.getEndPosition(),
          ),
          text: after,
          restore: (text) => text,
        },
      ];
      const geometry = bodies.map((body) => ({
        range: body.range,
        start: source.indexOf(body.text),
        end: source.indexOf(body.text) + body.text.length,
      }));
      const batch = await createBatch(bodies, {
        ...options(source),
        allowWholeDocument: true,
        sourceGeometry: geometry,
      });
      assert.equal(batch.text, source);
      assert.equal(
        (await batch.getEditPlan(source.replace("last=2", "last = 2"))).text,
        source.replace("last=2", "last = 2"),
      );
      assert.equal(await batch.getEditPlan(source.replace("last=2", "# %% Extra\nlast = 2")), null);
    } finally {
      buffer.destroy();
    }
  });

  it("matches native original and target coordinates when body changes span lines and suffixes", async () => {
    const cases = [
      ["first=1\n# tail\n", "first = 1\n# tail\n"],
      ["value='😀'\r\n# tail\r\n", "value='😁'\r\n# tail\r\n"],
      ["first=1; last=2\r\n# tail\r\n", "first = 1\r\nlast = 2\r\n# tail\r\n"],
      ["first=(\n  1\n)\n", "first = 1\n"],
      ["first=1\rlast=2\n", "first = 1\rlast = 2\n"],
      ["last=1", "last = 1\n"],
    ];
    for (const [before, after] of cases) {
      const header = "#%% First\r\n",
        separator = "#%% Last\n",
        tail = "tail=1\n";
      const source = header + before + (/\n$/.test(before) ? separator + tail : "");
      const original = new TextBuffer({ text: source });
      try {
        const firstRange = new Range(
          original.positionForCharacterIndex(header.length),
          original.positionForCharacterIndex(header.length + before.length),
        );
        const bodies = [{ range: firstRange, text: before, restore: (text) => text }];
        if (/\n$/.test(before))
          bodies.push({
            range: new Range(
              original.positionForCharacterIndex(source.length - tail.length),
              original.getEndPosition(),
            ),
            text: tail,
            restore: (text) => text,
          });
        const batch = await createBatch(bodies, { ...options(source), allowWholeDocument: true });
        const plan = await batch.getEditPlan(
          batch.text.replace(before, after).replace("tail=1", "tail = 1"),
        );
        assert.notEqual(plan, null);
        const target = new TextBuffer({ text: plan.text });
        try {
          let delta = 0;
          for (const edit of plan.edits) {
            const start = original.characterIndexForPosition(edit.oldRange.start),
              end = original.characterIndexForPosition(edit.oldRange.end);
            const mappedStart = target.positionForCharacterIndex(start + delta),
              mappedEnd = target.positionForCharacterIndex(start + delta + edit.newText.length);
            assert.deepEqual(edit.newRange, new Range(mappedStart, mappedEnd));
            delta += edit.newText.length - (end - start);
          }
          for (const edit of plan.edits.toSorted((a, b) =>
            b.oldRange.start.compare(a.oldRange.start),
          ))
            original.setTextInRange(edit.oldRange, edit.newText, { normalizeLineEndings: false });
          assert.equal(original.getText(), plan.text);
        } finally {
          target.destroy();
        }
      } finally {
        original.destroy();
      }
    }
  });

  it("caches scalar geometry without native buffers and checks supplied offsets against CRLF positions", async (t) => {
    const source = "#%% One\r\nname='😀'\r\n#%% Two\r\nvalue=1\r\n";
    const bodies = [block(1, "name='😀'\r\n"), block(3, "value=1\r\n")];
    const supplied = bodies.map((body) => ({
      range: body.range,
      start: source.indexOf(body.text),
      end: source.indexOf(body.text) + body.text.length,
    }));
    const batch = await createBatch(bodies, {
      ...options(source),
      allowWholeDocument: true,
      sourceGeometry: supplied,
    });
    const constructed = t.mock.method(TextBuffer.prototype, "setHistoryProvider");
    const target = batch.text.replace("value=1", "value = 1");
    assert.equal((await batch.getEditPlan(target)).text, source.replace("value=1", "value = 1"));
    assert.equal((await batch.getEditPlan(target)).text, source.replace("value=1", "value = 1"));
    assert.equal(constructed.mock.callCount(), 0);
    for (const scalar of [
      { ...supplied[0], start: -1 },
      { ...supplied[0], end: supplied[0].end + 1 },
    ]) {
      const invalid = await createBatch(bodies, {
        ...options(source),
        allowWholeDocument: true,
        sourceGeometry: [scalar, supplied[1]],
      });
      assert.equal(await invalid.getEditPlan(invalid.text), null);
    }
  });

  it("keeps UTF-16 surrogate pairs and CRLF intact at fast trim boundaries", async () => {
    const source = "value='😀'\r\n",
      target = "value='😁'\n";
    const body = { ...block(0, source), range: new Range([0, 0], [1, 0]) };
    const batch = await createBatch([body], { ...options(source), allowWholeDocument: true });
    const plan = await batch.getEditPlan(target);
    assert.deepEqual(plan.edits[0].oldRange.start, new Point(0, 7));
    const copy = new TextBuffer({ text: source });
    try {
      for (const edit of plan.edits)
        copy.setTextInRange(edit.oldRange, edit.newText, { normalizeLineEndings: false });
      assert.equal(copy.getText(), target);
    } finally {
      copy.destroy();
    }
  });

  it("matches buffer coordinates when source contains standalone carriage returns", async () => {
    const source = "value=1\rlast=2\r";
    const buffer = new TextBuffer({ text: source });
    try {
      const body = { range: buffer.getRange(), text: source, restore: (text) => text };
      const batch = await createBatch([body], { ...options(source), allowWholeDocument: true });
      const plan = await batch.getEditPlan(source.replaceAll("=", " = "));
      assert.equal(plan?.text, source.replaceAll("=", " = "));
      for (const edit of plan?.edits || [])
        buffer.setTextInRange(edit.oldRange, edit.newText, { normalizeLineEndings: false });
      assert.equal(buffer.getText(), plan?.text);
    } finally {
      buffer.destroy();
    }
  });

  it("preserves mixed line endings and opaque bytes while reconstructing the whole target", async () => {
    const source = "# %% First\r\nx=1\r\n# %% [raw]\npayload <😀>\r\n# %% Last\r\ny=2\r\n";
    const batch = await createBatch([block(1, "x=1\r\n"), block(5, "y=2\r\n")], options(source));
    const plan = await batch.getEditPlan(
      batch.text.replace("x=1", "x = 1").replace("y=2", "y = 2"),
    );
    assert.equal(plan.text, source.replace("x=1", "x = 1").replace("y=2", "y = 2"));
    assert.equal(
      plan.edits.every((edit) => [1, 5].includes(edit.oldRange.start.row)),
      true,
    );
  });

  it("falls back safely when the native differ groups a hunk across a protected header", async (t) => {
    const source = "# %% First\nx=1\n# %% Last\ny=2\n";
    const batch = await createBatch([block(1, "x=1\n"), block(3, "y=2\n")], options(source));
    const original = TextBuffer.prototype.getChangesToText;
    let calls = 0;
    t.mock.method(TextBuffer.prototype, "getChangesToText", function (...args) {
      if (++calls === 1)
        return [{ oldRange: new Range([0, 0], [4, 0]), newText: "unsafe grouped replacement" }];
      return original.apply(this, args);
    });
    const plan = await batch.getEditPlan(
      batch.text.replace("x=1", "x = 1").replace("y=2", "y = 2"),
    );
    assert.equal(plan.fallback, true);
    assert.equal(plan.text, source.replace("x=1", "x = 1").replace("y=2", "y = 2"));
    assert.equal(
      plan.edits.every((edit) => [1, 3].includes(edit.oldRange.start.row)),
      true,
    );
  });

  it("rejects edits outside the captured selection and source changes during restoration", async () => {
    const source = "# %%\nx=1; y=2\n";
    const selected = new Range([1, 0], [1, 3]);
    const batch = await createBatch([block(1, "x=1; y=2\n")], {
      ...options(source),
      range: selected,
    });
    assert.equal(await batch.getEditPlan("x = 1; y = 2\n"), null);
    let current = true;
    const stale = await createBatch(
      [
        block(1, "x=1; y=2\n", (text) => {
          current = false;
          return text;
        }),
      ],
      { source, isCurrent: () => current },
    );
    assert.equal(await stale.getEditPlan("x = 1; y = 2\n"), null);
  });
});
