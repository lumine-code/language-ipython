const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { Point, Range } = require("lumine");

describe("IPython source projection service", () => {
  let editor, service;
  const packagePath = (name) => {
    const sibling = path.resolve(__dirname, "../../..", name);
    return fs.existsSync(sibling) ? sibling : name;
  };
  async function open(source, scope = "source.python.ipy") {
    editor = await lumine.workspace.open();
    editor.setText(source);
    lumine.grammars.assignLanguageMode(editor.getBuffer(), scope);
    await editor.whenGrammarSettled();
    return service.project(editor);
  }
  beforeEach(async () => {
    for (const name of ["language-ipython", "language-python", "language-gfm", "language-html"]) {
      await lumine.packages.activatePackage(packagePath(name));
    }
    service = lumine.packages
      .getActivePackage("language-ipython")
      .mainModule.provideIPythonSource();
  });
  afterEach(() => {
    editor?.destroy();
    editor = null;
  });

  it("uses a linear cursor for a large body of commands without indexed child lookups", async () => {
    await open("# %% Commands\n" + "%pwd\n".repeat(10000));
    const proof = await editor.analyzeSyntax(
      require.resolve("../helpers/projection-inspection"),
      "collect",
      {},
    );
    assert.equal(proof.walks, 1);
    assert.equal(proof.deletes, 1);
    assert.ok(proof.steps < editor.getText().length * 8);
    assert.equal(proof.counts.sentinels, 10000);
    service.stateFor(editor.getBuffer()).cached = null;
    const projection = await service.project(editor);
    assert.ok(!projection.text.includes("%pwd"));
    assert.equal(projection.syntheticRanges.length, 10000);
    assert.equal(projection.isCurrent(), true);
  });

  it("projects with GC-owned cursors that have no explicit delete method", async () => {
    await open("value = 1\n");
    editor.setText("%pwd\r\nvalue = 1\r\n");
    await editor.whenGrammarSettled();
    const proof = await editor.analyzeSyntax(
      require.resolve("../helpers/projection-inspection"),
      "collect",
      { gcOwned: true },
    );
    assert.equal(proof.walks, 1);
    assert.equal(proof.deletes, 0);
    service.stateFor(editor.getBuffer()).cached = null;
    const projection = await service.project(editor);
    assert.equal(projection.source, "%pwd\r\nvalue = 1\r\n");
    assert.ok(!projection.text.includes("%pwd"));
    assert.ok(projection.text.includes("value = 1"));
    assert.equal(projection.isCurrent(), true);
  });

  it("is passive for ordinary Python and notebook fragment roles", async (t) => {
    assert.equal(await open("number = 1\n", "source.python"), null);
    lumine.grammars.assignLanguageMode(editor.getBuffer(), "source.python.ipy");
    await editor.whenGrammarSettled();
    t.mock.method(lumine.textEditors, "roleFor", () => "fragment");
    assert.equal(service.isApplicable(editor), false);
    assert.equal(await service.project(editor), null);
  });

  it("does not read a None document and releases cached projections until grammar restoration", async (t) => {
    const previous = await open("value = 1\n");
    const buffer = editor.getBuffer();
    const state = service.stateFor(buffer);
    assert.equal(state.cached, previous);
    lumine.grammars.assignLanguageMode(buffer, lumine.grammars.nullGrammar.scopeName);
    assert.equal(state.cached, null);
    assert.equal(state.source, null);
    const read = t.mock.method(buffer, "getText");
    assert.equal(await service.project(editor), null);
    assert.equal(read.mock.callCount(), 0);
    buffer.setText("value = 2\n");
    lumine.grammars.assignLanguageMode(buffer, "source.python.ipy");
    const restored = await service.project(editor);
    assert.equal(restored.source, "value = 2\n");
    assert.equal(restored.isCurrent(), true);
    assert.equal(previous.isCurrent(), false);
  });

  it("declines unavailable syntax before reading source and resumes a required projection", async (t) => {
    await open("value = 1\n");
    editor.setText("value = 2\n");
    const availability = t.mock.fn(
      globalThis.mockResult.value({
        available: false,
        reason: "failure",
      }),
    );
    Object.defineProperty(editor, "getSyntaxAvailability", {
      configurable: true,
      value: availability,
    });
    const read = t.mock.method(editor.getBuffer(), "getText");
    assert.equal(service.isApplicable(editor), true);
    assert.equal(await service.project(editor), null);
    assert.equal(read.mock.callCount(), 0);
    availability.mock.mockImplementation(globalThis.mockResult.value({ available: true }));
    const projection = await service.project(editor);
    assert.equal(projection.source, "value = 2\n");
    assert.equal(projection.isCurrent(), true);
  });

  it("stops retrying when syntax becomes unavailable during a pending projection", async (t) => {
    await open("value = 1\n");
    editor.setText("value = 2\n");
    let available = true,
      release,
      entered;
    t.mock.method(editor, "getSyntaxAvailability", () => ({ available }));
    const ready = new Promise((resolve) => {
      entered = resolve;
    });
    const build = service.buildSnapshot.bind(service);
    t.mock.method(service, "buildSnapshot", (...args) => {
      const snapshot = build(...args);
      entered();
      return new Promise((resolve) => {
        release = () => resolve(snapshot);
      });
    });
    const read = t.mock.method(editor.getBuffer(), "getText");
    const pending = service.project(editor);
    await ready;
    available = false;
    release();
    assert.equal(await pending, null);
    assert.equal(read.mock.callCount(), 1);
    assert.equal(service.stateFor(editor.getBuffer()).source, null);
    assert.equal(service.buildSnapshot.mock.callCount(), 1);
  });

  for (const restoreImmediately of [false, true]) {
    it(`retires an unresolved projection on None${restoreImmediately ? " and resumes before it finishes" : ""}`, async (t) => {
      await open("value = 1\n");
      editor.setText("value = 2\n");
      const buffer = editor.getBuffer();
      const build = service.buildSnapshot.bind(service);
      let release, entered, timer;
      const gate = new Promise((resolve) => (release = resolve));
      const started = new Promise((resolve) => (entered = resolve));
      let held = false;
      t.mock.method(service, "buildSnapshot", async (...args) => {
        if (!held) {
          held = true;
          entered();
          await gate;
        }
        return build(...args);
      });
      const pending = service.project(editor);
      try {
        await started;
        lumine.grammars.assignLanguageMode(buffer, lumine.grammars.nullGrammar.scopeName);
        assert.equal(service.stateFor(buffer).source, null);
        if (restoreImmediately) {
          buffer.setText("value = 3\n");
          lumine.grammars.assignLanguageMode(buffer, "source.python.ipy");
        }
        const result = await Promise.race([
          pending,
          new Promise((resolve) => (timer = setTimeout(() => resolve("still waiting"), 100))),
        ]);
        if (restoreImmediately) {
          assert.notEqual(result, "still waiting");
          if (result !== "still waiting") {
            assert.equal(result.source, "value = 3\n");
            assert.equal(result.isCurrent(), true);
            assert.equal(await service.project(editor), result);
          }
        } else assert.equal(result, null);
      } finally {
        clearTimeout(timer);
        release();
        await pending;
      }
    });
  }

  it("keeps ordinary Python, strings and comments byte-for-byte", async () => {
    const source = "text = '%%html 😀'\r\n# %pwd !shell\r\nvalue = 1\r\n";
    const projection = await open(source);
    assert.equal(projection.source, source);
    assert.equal(projection.text, source);
    assert.equal(projection.isIdentity, true);
    assert.equal(projection.protectedRanges.length, 0);
    assert.equal(projection.isPythonPosition([2, 3]), true);
  });

  it("prepares proven identity source without waiting for an unrelated editor parse", async (t) => {
    await open("value = 1\n");
    const mode = editor.getBuffer().getLanguageMode();
    const waits = t.mock.method(mode, "atGrammarSettlement");
    editor.setText("value = 2\n# ordinary comment\n");
    const projection = await service.project(editor);
    assert.equal(projection.text, editor.getText());
    assert.equal(waits.mock.callCount(), 0);
    editor.setText("value = !x\n");
    const mixed = await service.project(editor);
    assert.equal(mixed.text, "value = eval('')\n");
    assert.ok(waits.mock.callCount() > 0);
  });

  it("excludes all literal Markdown including fenced Python and raw bytes", async () => {
    const projection = await open(
      "# %% [markdown] Notes\r\n```python\r\nsecret = 1\r\n```\r\n# %% [raw]\r\nraw <😀>\r\n# %% [code]\r\nvisible = 2\r\n",
    );
    assert.ok(!projection.text.includes("secret"));
    assert.equal(projection.isIdentity, false);
    assert.ok(!projection.text.includes("raw <"));
    assert.ok(projection.text.includes("visible = 2"));
    assert.equal(projection.text.length, projection.source.length);
    assert.equal(projection.text.match(/\r\n/g).length, projection.source.match(/\r\n/g).length);
    assert.equal(projection.isPythonPosition([2, 4]), false);
    assert.equal(projection.isPythonPosition([5, 3]), false);
    assert.equal(projection.isPythonPosition([7, 4]), true);
    assert.deepEqual(
      (await projection.getFormattingBlocks()).map((block) => block.range.start.row),
      [7],
    );
  });

  it("keeps Python wrapper and interpreter bodies while excluding foreign and unknown magics", async () => {
    const projection = await open(
      "%%time\nfirst = 1\n# %%\n%%python3\nsecond = 2\n# %%\n%%html\n<h1>foreign</h1>\n# %%\n%%custom\nunknown <body>\n# %%\nlast = 3\n",
    );
    assert.ok(projection.text.includes("first = 1"));
    assert.ok(projection.text.includes("second = 2"));
    assert.ok(projection.text.includes("last = 3"));
    assert.ok(!projection.text.includes("%%time"));
    assert.ok(!projection.text.includes("foreign"));
    assert.ok(!projection.text.includes("unknown <"));
    assert.deepEqual(
      (await projection.getFormattingBlocks()).map((block) => block.range.start.row),
      [1, 4, 12],
    );
  });

  it("uses width-preserving statements even for one-character magics", async () => {
    const projection = await open("if ready:\n    !\n    %x\n    ?\nnext = 1\n");
    assert.equal(projection.text, "if ready:\n    0\n    0 \n    0\nnext = 1\n");
    assert.equal(projection.syntheticRanges.length, 3);
    assert.equal(projection.isPythonPosition([1, 4]), false);
    assert.equal(projection.isPythonPosition([1, 5]), false);
    assert.equal(projection.isPythonPosition([4, 2]), true);
  });

  it("protects highlighted magic payloads and cell-header setup from analysis and formatting", async () => {
    const source =
      "%timeit -n 3 prs.nodes_dissup(151)\r\nresult = %timeit -o work(9)\r\n# %% Timing\r\n%%timeit -n 3 items = list(range(3))\r\nsum(items)\r\n";
    const projection = await open(source);
    assert.equal(projection.source, source);
    assert.ok(!projection.text.includes("nodes_dissup"));
    assert.ok(!projection.text.includes("work(9)"));
    assert.ok(!projection.text.includes("list(range(3))"));
    assert.ok(projection.text.includes("result = eval('')"));
    assert.ok(projection.text.includes("sum(items)"));
    for (const position of [
      [0, 20],
      [1, 26],
      [3, 25],
    ])
      assert.equal(projection.isPythonPosition(position), false);
    assert.equal(projection.isPythonPosition([4, 4]), true);
    const blocks = await projection.getFormattingBlocks();
    assert.deepEqual(
      blocks.map((block) => block.range.start.row),
      [0, 4],
    );
    assert.ok(!blocks[0].text.includes("nodes_dissup"));
    assert.ok(!blocks[0].text.includes("work(9)"));
    assert.equal(blocks[0].restore(blocks[0].text), editor.getTextInBufferRange(blocks[0].range));
  });

  it("permits the first edit in empty Python bodies without exposing empty opaque bodies", async () => {
    await open("");
    for (const source of ["", "# %%\n", "%%time\n", "%%python3\n"]) {
      editor.setText(source);
      const projection = await service.project(editor);
      const end = editor.getBuffer().getEndPosition();
      assert.equal(projection.isPythonPosition(end), true);
      assert.notEqual(
        projection.mapEdits([{ oldRange: new Range(end, end), newText: "value = 1" }]),
        null,
      );
    }
    for (const source of ["# %%", "# %% [raw]\n", "# %% [markdown]\n", "%%html\n", "%%custom\n"]) {
      editor.setText(source);
      const projection = await service.project(editor);
      assert.equal(projection.isPythonPosition(editor.getBuffer().getEndPosition()), false);
    }
  });

  it("masks complete continued commands while preserving physical row mappings and formatter restoration", async () => {
    const join = "\\\r\n";
    const source =
      "!echo one " +
      join +
      "  two\r\n" +
      "%timeit -n " +
      join +
      "  2 work(9)\r\n" +
      "value = !" +
      join +
      "  echo result\r\n" +
      "after = 1\r\n";
    const projection = await open(source);
    assert.equal(projection.text.match(/\r\n/g).length, 7);
    assert.ok(!projection.text.includes("two"));
    assert.ok(!projection.text.includes("work(9)"));
    assert.ok(!projection.text.includes("echo result"));
    assert.ok(projection.text.includes("value = eval('')"));
    assert.ok(projection.text.includes("after = 1\r\n"));
    for (const row of [1, 3, 5]) assert.equal(projection.isPythonPosition([row, 3]), false);
    assert.deepEqual(projection.toServerPosition([6, 5]), new Point(6, 5));
    assert.deepEqual(projection.fromServerPosition([6, 5]), new Point(6, 5));
    const blocks = await projection.getFormattingBlocks();
    assert.equal(blocks.length, 1);
    assert.ok(!blocks[0].text.includes("two"));
    assert.equal(blocks[0].restore(blocks[0].text), source);
  });

  it("protects magic documentation, wildcard searches and integer-subscript help", async () => {
    const source = "%%timeit?\nnp.*?\nitems[-1]??\n# %% Next\nvalue = 1\n";
    const projection = await open(source);
    assert.ok(!projection.text.includes("timeit"));
    assert.ok(!projection.text.includes("np.*"));
    assert.ok(!projection.text.includes("items[-1]"));
    assert.ok(projection.text.includes("value = 1\n"));
    assert.equal(projection.isPythonPosition([2, 2]), false);
    assert.equal(projection.isPythonPosition([4, 2]), true);
    const blocks = await projection.getFormattingBlocks();
    assert.equal(blocks[0].restore(blocks[0].text), editor.getTextInBufferRange(blocks[0].range));
  });

  it("preserves row mappings and original bytes for a continued timeit Python payload", async () => {
    const source = "%timeit -n 2 work(\\\r\n    9)\r\nafter = 1\r\n";
    const projection = await open(source);
    assert.equal(projection.text.match(/\r\n/g).length, 3);
    assert.ok(!projection.text.includes("work("));
    assert.ok(!projection.text.includes("9)"));
    assert.equal(projection.isPythonPosition([1, 4]), false);
    assert.deepEqual(projection.toServerPosition([2, 5]), new Point(2, 5));
    assert.deepEqual(projection.fromServerPosition([2, 5]), new Point(2, 5));
    const blocks = await projection.getFormattingBlocks();
    assert.equal(blocks[0].restore(blocks[0].text), source);
  });

  it("maps expanding Any RHS endpoints but rejects edits and requests inside it", async () => {
    const projection = await open("value = !x\r\nafter = 1\r\n");
    assert.equal(projection.text, "value = eval('')\r\nafter = 1\r\n");
    assert.deepEqual(projection.toServerPosition([0, 10]), new Point(0, 16));
    assert.deepEqual(projection.fromServerPosition([0, 16]), new Point(0, 10));
    assert.equal(projection.toServerPosition([0, 9]), null);
    assert.equal(projection.fromServerPosition([0, 9]), null);
    assert.deepEqual(
      projection.fromServerRange([
        [0, 0],
        [0, 16],
      ]),
      new Range([0, 0], [0, 10]),
    );
    assert.equal(
      projection.isPythonRange([
        [0, 0],
        [0, 10],
      ]),
      false,
    );
    assert.deepEqual(projection.toServerPosition([1, 5]), new Point(1, 5));
    assert.equal(
      projection.mapEdits([{ oldRange: new Range([0, 9], [0, 10]), newText: "x" }]),
      null,
    );
  });

  it("resolves successive token endpoints on one line without rescanning the buffer", async (t) => {
    const text = "value = !x\r\n" + "result = '🎵' + value\r\n";
    const projection = await open(text);
    const buffer = editor.getBuffer();
    const lookup = t.mock.method(buffer, "characterIndexForPosition");
    const reverse = t.mock.method(buffer, "positionForCharacterIndex");
    for (let column = 0; column < 21; column++) {
      const span = new Range([1, column], [1, column + 1]);
      const mapped = projection.fromServerRange(span);
      assert.deepEqual(mapped, span);
      assert.equal(projection.ownsRange(mapped), true);
    }
    assert.equal(lookup.mock.callCount(), 1);
    assert.equal(reverse.mock.callCount(), 0);
    assert.equal(projection.fromServerPosition([1, 22]), null);
    assert.equal(
      projection.isPythonRange([
        [1, 21],
        [1, 22],
      ]),
      false,
    );
    assert.equal(projection.fromServerPosition([0, 9]), null);
    assert.deepEqual(projection.fromServerPosition([0, 16]), new Point(0, 10));
    assert.deepEqual(projection.fromServerPosition([2, 0]), new Point(2, 0));
    assert.deepEqual(projection.fromServerPosition([1, 21]), new Point(1, 21));

    editor.setText("changed\nresult\n");
    assert.equal(projection.fromServerPosition([1, 0]), null);
    assert.equal(
      projection.ownsRange([
        [1, 0],
        [1, 2],
      ]),
      false,
    );
  });

  it("maps only ordinary edits atomically and protects compact marker spellings", async () => {
    const projection = await open("#%%$$# Legacy\nvalue = !x\nother = 2\n");
    const ordinary = { oldRange: new Range([2, 8], [2, 9]), newText: "3" };
    assert.deepEqual(projection.mapEdits([ordinary]), [ordinary]);
    const header = { oldRange: new Range([0, 0], [0, 3]), newText: "# %%" };
    assert.equal(projection.mapEdits([ordinary, header]), null);
    assert.equal(
      projection.mapEdits([{ oldRange: new Range([1, 0], [2, 9]), newText: "replaced" }]),
      null,
    );
    assert.equal(
      projection.mapEdits([{ oldRange: new Range([0, 0], [3, 0]), newText: projection.text }]),
      null,
    );
    assert.equal(editor.getText(), projection.source);
  });

  it("converts codepoints and UTF16 in both original and projected text", async () => {
    const projection = await open("value = '😀'; name = !😀\nnext = '😀'\n");
    assert.deepEqual(projection.sourceToCodePointPosition([0, 14]), new Point(0, 13));
    assert.deepEqual(projection.sourceFromCodePointPosition([0, 13]), new Point(0, 14));
    assert.deepEqual(projection.toCodePointPosition([0, 14]), new Point(0, 13));
    assert.deepEqual(projection.fromCodePointPosition([0, 13]), new Point(0, 14));
    assert.equal(projection.sourceToCodePointPosition([0, 10]), null);
    assert.deepEqual(projection.toCodePointPosition([1, 11]), new Point(1, 10));
    assert.deepEqual(projection.fromCodePointPosition([1, 10]), new Point(1, 11));
  });

  it("keeps ASCII endpoints and surrogate pairs correct across Unicode chunk boundaries", async () => {
    const prefix = "value = '";
    const source =
      prefix + "x".repeat(4095 - prefix.length) + "😀" + "x".repeat(8192 - 4097) + "😀tail'\n";
    const projection = await open(source);
    for (const mapper of [projection.sourceToCodePointPosition, projection.toCodePointPosition]) {
      assert.deepEqual(mapper([0, 0]), new Point(0, 0));
      assert.deepEqual(mapper([0, 4095]), new Point(0, 4095));
      assert.equal(mapper([0, 4096]), null);
      assert.deepEqual(mapper([0, 4097]), new Point(0, 4096));
      assert.deepEqual(mapper([0, 8192]), new Point(0, 8191));
      assert.equal(mapper([0, 8193]), null);
      assert.deepEqual(mapper([0, 8194]), new Point(0, 8192));
      assert.deepEqual(mapper([0, source.length - 1]), new Point(0, source.length - 3));
    }
    for (const mapper of [
      projection.sourceFromCodePointPosition,
      projection.fromCodePointPosition,
    ]) {
      assert.deepEqual(mapper([0, 4095]), new Point(0, 4095));
      assert.deepEqual(mapper([0, 4096]), new Point(0, 4097));
      assert.deepEqual(mapper([0, 8191]), new Point(0, 8192));
      assert.deepEqual(mapper([0, 8192]), new Point(0, 8194));
      assert.deepEqual(mapper([0, source.length - 3]), new Point(0, source.length - 1));
    }
    editor.setText("value = 1\n");
    const ascii = await service.project(editor);
    assert.deepEqual(ascii.toCodePointPosition([0, 0]), new Point(0, 0));
    assert.deepEqual(ascii.fromCodePointPosition([0, 9]), new Point(0, 9));
    assert.equal(ascii.fromCodePointPosition([0, 10]), null);
  });

  it("shares one AST snapshot per revision without creating another parser", async (t) => {
    const builds = t.mock.method(service, "buildSnapshot");
    await open("value = 1\n%pwd\n");
    const mode = editor.getBuffer().getLanguageMode();
    const creates = mode.createParserForLanguage
      ? t.mock.method(mode, "createParserForLanguage")
      : null;
    const queries = t.mock.method(editor.getBuffer(), "analyzeSyntax");
    const [first, second] = await Promise.all([service.project(editor), service.project(editor)]);
    assert.equal(first, second);
    assert.equal(builds.mock.callCount(), 1);
    if (creates) assert.equal(creates.mock.callCount(), 0);
    assert.equal(queries.mock.callCount(), 0);
    editor.setText("value = 2\n%pwd\n");
    assert.equal(first.isCurrent(), false);
    assert.equal(first.mapEdits([]), null);
    await editor.whenGrammarSettled();
    const latest = await service.project(editor);
    assert.equal(builds.mock.callCount(), 2);
    assert.equal(queries.mock.callCount(), 1);
    assert.equal(latest.source, editor.getText());
    assert.equal(latest.isCurrent(), true);
  });

  it("prepares one module from the scaffold without walking native Python injections", async (t) => {
    await open(
      "import os\n# %% [markdown]\nsecret = 'Markdown only'\n# %% Timing\n%%time\nvalue = !x\n# %% Result\nresult = os.getcwd()\n",
    );
    const proof = await editor.analyzeSyntax(
      require.resolve("../helpers/projection-inspection"),
      "collect",
      {},
    );
    assert.equal(proof.pythonLayers, 1);
    assert.equal(proof.walks, 1);
    assert.equal(proof.deletes, 1);
    const queries = t.mock.method(editor.getBuffer(), "analyzeSyntax");
    // Use the current service generation, without its already prepared cache.
    const isolated = new service.constructor();
    try {
      const projection = await isolated.project(editor);
      assert.ok(projection.text.includes("import os\n"));
      assert.ok(projection.text.includes("value = eval('')\n"));
      assert.ok(projection.text.includes("result = os.getcwd()\n"));
      assert.ok(!projection.text.includes("Markdown only"));
      assert.ok(!projection.text.includes("%%time"));
      assert.equal(queries.mock.callCount(), 1);
    } finally {
      isolated.dispose();
    }
  });

  it("keeps a shared-buffer snapshot current after its first split closes", async (t) => {
    const builds = t.mock.method(service, "buildSnapshot");
    const first = await open("value = !x\n");
    const second = editor.copy();
    try {
      assert.equal(second.getBuffer(), editor.getBuffer());
      assert.equal(await service.project(second), first);
      editor.destroy();
      assert.equal(first.isCurrent(), true);
      assert.equal(await service.project(second), first);
      assert.equal(builds.mock.callCount(), 1);
      second.setText("value = !y\n");
      assert.equal(first.isCurrent(), false);
      const latest = await service.project(second);
      assert.equal(latest.source, "value = !y\n");
      assert.equal(builds.mock.callCount(), 2);
    } finally {
      second.destroy();
    }
  });

  it("reads the whole buffer once when classifying many magic headers", async (t) => {
    const source = "# %%\n%%bash\necho foreign\n# %%\n%%time\nvalue = 1\n".repeat(100);
    const original = await service.projectText(source);
    try {
      const model = [...service.owned][0],
        buffer = model.getBuffer();
      service.stateFor(buffer).cached = null;
      const reads = t.mock.method(buffer, "getText");
      const projection = await service.project(model);
      assert.equal(reads.mock.callCount(), 1);
      assert.ok(!projection.text.includes("echo foreign"));
      assert.ok(projection.text.includes("value = 1"));
    } finally {
      original.dispose();
    }
  });

  it("reads only bounded magic names even with long headers and an empty final body", async () => {
    const title = "section ".repeat(1024);
    const source = `# %% ${title}\r\n%%time ${title}\r\nvalue = 1\r\n# %%\r\n%%python3\r\n`;
    const projection = await open(source);
    const proof = await editor.analyzeSyntax(
      require.resolve("../helpers/projection-inspection"),
      "collect",
      {},
    );
    assert.ok(proof.longestSlice > 0 && proof.longestSlice <= 16);
    assert.equal(projection.source, source);
    assert.ok(projection.text.includes("value = 1"));
    assert.equal(projection.isPythonPosition([5, 0]), true);
  });

  it("preserves line endings and UTF-16 widths when an opaque edit crosses mask chunks", async () => {
    const header = "# %% [raw]\r\n";
    const first = "a".repeat(4095);
    const second = "é".repeat(4094);
    const tail = "\n# %%\r\nvalue = 2\r\n";
    const original = await open(header + first + "\r\n" + second + "xy" + tail);
    const masked = header + " ".repeat(4095) + "\r\n" + " ".repeat(4096) + tail;
    assert.equal(original.text, masked);
    assert.deepEqual(original.sourceToCodePointPosition([2, 4096]), new Point(2, 4096));
    editor.getBuffer().setTextInRange(
      [
        [2, 4094],
        [2, 4096],
      ],
      "😀",
    );
    const changed = await service.project(editor);
    assert.equal(original.isCurrent(), false);
    assert.equal(changed.text, masked);
    assert.equal(changed.sourceToCodePointPosition([2, 4095]), null);
    assert.deepEqual(changed.sourceToCodePointPosition([2, 4096]), new Point(2, 4095));
    assert.deepEqual(changed.toCodePointPosition([2, 4096]), new Point(2, 4096));
    assert.deepEqual(changed.toServerPosition([4, 5]), new Point(4, 5));
    assert.deepEqual(changed.fromServerPosition([4, 5]), new Point(4, 5));
  });

  it("builds formatting blocks lazily and shares concurrent formatter preparation", async (t) => {
    const projection = await open("# %%\nvalue = !x\n# %%\nother = 1\n");
    const positions = t.mock.method(editor.getBuffer(), "positionForCharacterIndex");
    assert.deepEqual(
      projection.pythonFormattingRegions.map((item) => item.start.row),
      [1, 3],
    );
    assert.equal(positions.mock.callCount(), 0);
    const [first, second] = await Promise.all([
      projection.getFormattingBlocks(),
      projection.getFormattingBlocks(),
    ]);
    assert.equal(first, second);
    assert.equal(first.length, 2);
    assert.equal(positions.mock.callCount(), 0);
    const batch = await projection.getFormattingBatch();
    const [cachedFirst, cachedSecond] = await Promise.all([
      projection.getFormattingBatch(),
      projection.getFormattingBatch(),
    ]);
    assert.equal(cachedFirst, batch);
    assert.equal(cachedSecond, batch);
    assert.deepEqual(
      batch.restore(batch.text),
      first.map((block) => ({
        range: block.range,
        text: block.restore(block.text),
      })),
    );
    assert.equal(positions.mock.callCount(), 0);
    const selected = await projection.getFormattingBatch([
      [
        [3, 0],
        [3, 9],
      ],
    ]);
    assert.deepEqual(selected.restore(selected.text), [
      { range: first[1].range, text: "other = 1\n" },
    ]);
    editor.setText("changed = 2\n");
    assert.deepEqual(await projection.getFormattingBlocks(), []);
    assert.equal(await projection.getFormattingBatch(), null);
  });

  it("allows whole-document replacement only for complete Python formatting", async () => {
    for (const source of [
      "value=1\n",
      "# %% First\nvalue=1\n# %% Last\nnext=2\n",
      "%%time\nvalue=1\n",
      "%%python3\nvalue=1\n",
    ]) {
      const projection = await open(source);
      const batch = await projection.getFormattingBatch();
      assert.equal(
        (await batch.getEditPlan(batch.text.replace("value=1", "value = 1"))).replaceWholeDocument,
        true,
      );
      const partial = await projection.getFormattingBatch(projection.pythonFormattingRegions[0]);
      assert.equal((await partial.getEditPlan(partial.text)).replaceWholeDocument, false);
      editor.destroy();
      editor = null;
    }
    for (const header of ["# %% [markdown]\n", "# %% [raw]\n", "%%html\n", "%%unknown\n"]) {
      const projection = await open(header + "# %%\nvalue=1\n");
      const batch = await projection.getFormattingBatch();
      assert.equal(
        (await batch.getEditPlan(batch.text.replace("value=1", "value = 1"))).replaceWholeDocument,
        false,
      );
      editor.destroy();
      editor = null;
    }
  });

  it("keeps raw/Markdown identity-looking whitespace and empty cells off the canonical host path", async () => {
    for (const prefix of ["# %% [raw]\n \n", "# %% [markdown]\n", "# %% Empty\n", "%%time\n"]) {
      const source = prefix + "# %% One\nfirst=1\n# %% Two\nlast=2\n";
      const projection = await open(source),
        batch = await projection.getFormattingBatch();
      assert.notEqual(batch.text, source);
      assert.ok(batch.text.includes("__lumine_ipy_batch_"));
      editor.destroy();
      editor = null;
    }
  });

  it("converts queried Python rows independently of a large opaque Unicode body", async () => {
    const projection = await open("# %% [raw]\n" + "😀".repeat(65536) + "\n# %%\nvalue = '😀'\n");
    assert.deepEqual(projection.toCodePointPosition([3, 12]), new Point(3, 11));
    assert.deepEqual(projection.fromCodePointPosition([3, 11]), new Point(3, 12));
    assert.deepEqual(projection.sourceToCodePointPosition([3, 12]), new Point(3, 11));
    assert.deepEqual(projection.sourceFromCodePointPosition([3, 11]), new Point(3, 12));
    assert.equal(projection.toCodePointPosition([3, 10]), null);
    assert.deepEqual(projection.toCodePointPosition([1, 100]), new Point(1, 100));
    assert.deepEqual(projection.sourceToCodePointPosition([1, 100]), new Point(1, 50));
  });

  it("returns reversible formatting blocks without headers or foreign bodies", async () => {
    const source = "#%%$$# Code\nvalue=!x\nif ready:\n    %pwd\n# %% [raw]\nraw <payload>\n";
    const projection = await open(source);
    const blocks = await projection.getFormattingBlocks();
    assert.equal(blocks.length, 1);
    const block = blocks[0];
    assert.deepEqual(block.range, new Range([1, 0], [4, 0]));
    assert.ok(!block.text.includes("#%%"));
    assert.ok(!block.text.includes("raw <payload>"));
    assert.equal(block.restore(block.text), "value=!x\nif ready:\n    %pwd\n");
    assert.equal(
      block.restore(block.text.replace("value=", "value = ")),
      "value = !x\nif ready:\n    %pwd\n",
    );
    assert.equal(editor.getText(), source);
  });

  it("rejects missing, duplicated, quoted and wrapped formatting sentinels", async () => {
    const projection = await open("value = !x\n%pwd\n");
    const block = (await projection.getFormattingBlocks())[0];
    const calls = block.text.match(/__lumine_ipy_\d+_(?:rhs|statement)_\d+\(\)/g);
    assert.equal(block.restore(block.text.replace(calls[0], "0")), null);
    assert.equal(block.restore(block.text + calls[1] + "\n"), null);
    assert.equal(block.restore(block.text.replace(calls[1], '"' + calls[1] + '"')), null);
    assert.equal(block.restore(block.text.replace(calls[0], "(\n" + calls[0] + "\n)")), null);
  });

  it("retries when the source changes during cooperative masking", async (t) => {
    await open("# %% [raw]\n" + "x".repeat(32768) + "\n# %%\nlast = 1\n");
    editor.setText("# %% [raw]\n" + "y".repeat(32768) + "\n# %%\nlast = 2\n");
    const build = service.buildSnapshot.bind(service);
    let entered, release;
    const started = new Promise((resolve) => {
      entered = resolve;
    });
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    let delay = true;
    t.mock.method(service, "buildSnapshot", async (...args) => {
      if (delay) {
        delay = false;
        entered();
        await gate;
      }
      return build(...args);
    });
    const pending = service.project(editor);
    await started;
    editor.setText("# %% [raw]\nchanged\n# %%\nlast = 3\n");
    release();
    const projection = await pending;
    assert.equal(projection.source, editor.getText());
    assert.ok(projection.text.includes("last = 3"));
    assert.equal(projection.isCurrent(), true);
  });

  it("cancels one caller without cancelling a shared projection for another", async () => {
    await open("# %% [raw]\n" + "x".repeat(32768) + "\n# %%\nlast = 1\n");
    editor.setText("# %% [raw]\n" + "y".repeat(32768) + "\n# %%\nlast = 2\n");
    const controller = new AbortController();
    const cancelled = service.project(editor, { signal: controller.signal });
    const shared = service.project(editor);
    controller.abort();
    await assert.rejects(cancelled);
    assert.equal((await shared).isCurrent(), true);
  });

  it("retries shared work when settled syntax changes without another text revision", async (t) => {
    await open("# %% [raw]\nopaque\n# %%\nlast = 1\n");
    editor.setText("# %% [raw]\nchanged\n# %%\nlast = 2\n");
    await editor.whenGrammarSettled();
    const buffer = editor.getBuffer();
    const revision = buffer.getTextRevision();
    const reads = t.mock.method(buffer, "getText");
    let token = Object.freeze({});
    t.mock.method(buffer, "getSyntaxSnapshotToken", () => token);
    const build = service.buildSnapshot.bind(service);
    let invalidated = false;
    const builds = t.mock.method(service, "buildSnapshot", (...args) => {
      if (!invalidated) {
        invalidated = true;
        // A worker can publish new syntax at the same document revision.
        token = Object.freeze({});
      }
      return build(...args);
    });

    const controller = new AbortController();
    const cancelled = service.project(editor, { signal: controller.signal });
    const firstPending = service.project(editor);
    const secondPending = service.project(editor);
    controller.abort();
    await assert.rejects(cancelled);
    const [first, second] = await Promise.all([firstPending, secondPending]);

    assert.equal(first, second);
    assert.equal(first.isCurrent(), true);
    assert.equal(reads.mock.callCount(), 1);
    assert.equal(first.source, editor.getText());
    assert.equal(buffer.getTextRevision(), revision);
    assert.equal(builds.mock.callCount(), 2);
  });

  it("invalidates snapshots and releases cache subscriptions on package deactivation", async () => {
    const projection = await open("value = 1\n");
    await lumine.packages.deactivatePackage("language-ipython");
    assert.equal(projection.isCurrent(), false);
    assert.equal(service.live.size, 0);
    assert.deepEqual(await projection.getFormattingBlocks(), []);
    await lumine.packages.activatePackage(packagePath("language-ipython"));
    const fresh = lumine.packages
      .getActivePackage("language-ipython")
      .mainModule.provideIPythonSource();
    assert.notEqual(fresh, service);
  });

  it("projects closed-file text through one detached core model without filesystem or registry changes", async (t) => {
    const count = lumine.textEditors.getEditors().length;
    const modelBuilds = t.mock.method(lumine.workspace, "buildTextEditor");
    const projection = await service.projectText("# %% [raw]\nopaque\n# %%\nvalue = !x\n", {
      filePath: "/metadata-only/not-created.ipy",
    });
    assert.equal(modelBuilds.mock.callCount(), 1);
    assert.equal(projection.filePath, "/metadata-only/not-created.ipy");
    assert.ok(projection.text.includes("value = eval('')"));
    assert.ok(!projection.text.includes("opaque"));
    assert.equal(projection.isCurrent(), true);
    assert.equal(service.owned.size, 1);
    assert.equal(lumine.textEditors.getEditors().length, count);
    projection.dispose();
    projection.dispose();
    assert.equal(projection.isCurrent(), false);
    assert.equal(service.owned.size, 0);
    assert.equal(lumine.textEditors.getEditors().length, count);
  });

  it("destroys detached models on cancellation and provider disposal", async () => {
    const count = lumine.textEditors.getEditors().length;
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(service.projectText("value = 1\n", { signal: controller.signal }));
    assert.equal(service.owned.size, 0);
    const projection = await service.projectText("value = 1\n");
    assert.equal(service.owned.size, 1);
    await lumine.packages.deactivatePackage("language-ipython");
    assert.equal(projection.isCurrent(), false);
    assert.equal(service.owned.size, 0);
    assert.equal(lumine.textEditors.getEditors().length, count);
  });
});
