const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const model = {};
vm.createContext(model);
vm.runInContext(fs.readFileSync("web/js/data.js", "utf8"), model);
vm.runInContext(
  fs.readFileSync("web/js/scene.js", "utf8") + ";globalThis.Scene=OfficeScene;",
  model,
);
test("vacant workstations remain physical scenery and never become observed agents", () => {
  const scene = Object.create(model.Scene.prototype);
  scene.chars = new Map();
  const settings = { max_chars: 4 };
  scene.update([], settings, null, null, "every");
  const empty = scene.layout(1100);
  assert.equal(empty.seats.length, 0);
  assert.equal(empty.workstations.length, 4);
  assert.equal(empty.columns, 4);
  assert.equal(scene.chars.size, 0);
  const agents = [{ id: "alpha", platform: "codex" }];
  scene.update(agents, settings, null, null, "every");
  const first = scene.layout(1100).seats[0];
  scene.update(
    [...agents, { id: "beta", platform: "opencode" }],
    settings,
    null,
    null,
    "every",
  );
  const next = scene.layout(1100);
  assert.equal(
    next.seats[0].x,
    first.x,
    "arrivals do not move an established desk",
  );
  assert.equal(next.seats[0].y, first.y);
  scene.filter = "claude";
  const filtered = scene.layout(1100);
  assert.equal(filtered.seats.length, 0);
  assert.equal(
    filtered.workstations.length,
    4,
    "filters keep the physical desks",
  );
  assert.equal(scene.layout(390).workstations.length, 2);
});
test("wall signs fit measured width and keep Unicode characters intact", () => {
  const scene = Object.create(model.Scene.prototype),
    drawn = [];
  scene.ctx = {
    measureText: (value) => ({ width: Array.from(value).length * 2 }),
    fillText: (value) => drawn.push(value),
  };
  scene.text("A🌱BCDEFG", 0, 0, "#fff", 4, "center", 10);
  scene.text("Office", 0, 0, "#fff", 4, "center", 36);
  assert.deepEqual(drawn, ["A🌱BC…", "Office"]);
});
test("following is explicit, validates the visible actor, and stops without resetting the view", () => {
  const changes = [];
  const scene = Object.create(model.Scene.prototype);
  Object.assign(scene, {
    agents: [{ id: "alpha", platform: "opencode" }],
    filter: "every",
    following: null,
    zoom: 1,
    pan: { x: 12, y: -20 },
    draw() {},
    onFollowChange: (id) => changes.push(id),
  });
  assert.equal(scene.followAgent("missing"), false);
  assert.equal(scene.following, null);
  assert.equal(scene.followAgent("alpha"), true);
  assert.equal(scene.following, "alpha");
  assert.equal(scene.zoom, 1.75);
  assert.equal(scene.followAgent("alpha"), true);
  assert.deepEqual(changes, ["alpha"]);
  assert.equal(scene.followAgent(null), true);
  assert.equal(scene.following, null);
  assert.deepEqual(scene.pan, { x: 12, y: -20 });
  assert.deepEqual(changes, ["alpha", null]);
  scene.filter = "claude";
  assert.equal(scene.followAgent("alpha"), false);
});
test("follow camera tracks the character and keeps floor edges inside bounded pan", () => {
  const scene = Object.create(model.Scene.prototype);
  Object.assign(scene, {
    following: "alpha",
    chars: new Map([["alpha", { x: 192, y: 254 }]]),
    pan: { x: 0, y: 0 },
    relayout: false,
  });
  const room = {
    w: 400,
    h: 600,
    seats: [{ a: { id: "alpha" }, x: 80, y: 100 }],
  };
  scene.followCamera(room, 500, 500, 2);
  assert.equal(
    scene.pan.x,
    0,
    "uses moving character x rather than its distant desk",
  );
  assert.equal(scene.pan.y, 60);
  scene.chars.get("alpha").x = -50;
  scene.chars.get("alpha").y = 999;
  scene.followCamera(room, 500, 500, 2);
  assert.equal(scene.pan.x, 162);
  assert.equal(scene.pan.y, -362);
  scene.followCamera(room, 1000, 1600, 1);
  assert.equal(Math.abs(scene.pan.x), 0);
  assert.equal(Math.abs(scene.pan.y), 0);
});
test("filtering or removing the followed session clears the camera target", () => {
  const scene = Object.create(model.Scene.prototype);
  const changes = [];
  Object.assign(scene, {
    chars: new Map(),
    following: "alpha",
    onFollowChange: (id) => changes.push(id),
  });
  const agent = { id: "alpha", platform: "opencode" };
  scene.update([agent], {}, null, "alpha", "claude");
  assert.equal(scene.following, null);
  scene.following = "alpha";
  scene.update([], {}, null, null, "every");
  assert.equal(scene.following, null);
  assert.deepEqual(changes, [null, null]);
});
test("appearance preferences accept only supported finishes and subagent styles", () => {
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(
        model.normalizeSettings({
          theme: "juniper",
          desk_style: "slate",
          subagent_style: "robot",
        }),
      ),
    ),
    { theme: "juniper", desk_style: "slate", subagent_style: "robot" },
  );
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(
        model.normalizeSettings({
          desk_style: "remote-url",
          subagent_style: ["robot"],
        }),
      ),
    ),
    {},
  );
});
test("delegated sessions use the selected character style without changing parents", () => {
  const parent = { id: "parent", kind: "agent" };
  const child = { id: "child", kind: "subagent", parent: "parent" };
  assert.match(
    model.characterSpriteKey(parent, { subagent_style: "robot" }),
    /^char[0-5]$/,
  );
  assert.equal(
    model.characterSpriteKey(child, { subagent_style: "robot" }),
    "studio-assistant",
  );
  assert.match(
    model.characterSpriteKey(child, { subagent_style: "people" }),
    /^char[0-5]$/,
  );
  assert.equal(model.characterSpriteKey(child, {}), "studio-assistant");
});
test("new workstation props retain finite collision bounds through responsive reflow", () => {
  for (const grid of [
    { w: 210, h: 238 },
    { w: 344, h: 262 },
  ]) {
    const result = model.resolveFurniture(
      [
        { kind: "focusbooth", x: 0.5, y: 0.65 },
        { kind: "filingcabinet", x: 0.5, y: 0.65 },
      ],
      grid,
      [],
    );
    assert.equal(result.unplaced, 0);
    assert.equal(result.props.length, 2);
    const [a, b] = result.props.map((p) => p.bounds);
    assert.equal(model.overlapsRect(a, b), false);
    for (const bounds of [a, b]) {
      assert.ok(Object.values(bounds).every(Number.isFinite));
      assert.ok(bounds.x >= 7 && bounds.y >= 28);
      assert.ok(bounds.x + bounds.w <= grid.w - 7);
      assert.ok(bounds.y + bounds.h <= grid.h - 10);
    }
  }
});
test("single-row rooms keep labels and amenities clear while desktop rooms avoid an extra vacant row", () => {
  for (const [width, count] of [
    [390, 2],
    [1100, 2],
    [1100, 6],
  ]) {
    const scene = Object.create(model.Scene.prototype);
    scene.chars = new Map();
    scene.update(
      Array.from({ length: count }, (_, i) => ({ id: "session-" + i })),
      { max_chars: 6 },
      null,
      null,
      "every",
    );
    const room = scene.layout(width),
      stations = room.seats.map((s) => ({
        x: s.x - 12,
        y: s.y - 25,
        w: 64,
        h: 72,
      })),
      decor = model.defaultDecor(room, []),
      lounge = decor.filter((p) => ["sofa", "coffee", "lamp"].includes(p.kind)),
      aisle =
        Math.min(...lounge.map((p) => p.y)) -
        Math.max(...stations.map((p) => p.y + p.h));
    assert.ok(
      aisle >= 16,
      "workstation labels retain a walking aisle before the lounge",
    );
    if (width >= 600)
      assert.ok(
        aisle <= 64,
        "one desk row does not leave an extra empty row in the middle",
      );
    for (const station of stations)
      assert.ok(
        decor.every((p) => !model.overlapsRect(station, p)),
        "desks and nameplates stay clear of shared amenities",
      );
    assert.ok(
      room.seats.every((s) => Number.isFinite(s.x) && Number.isFinite(s.y)),
    );
  }
});
test("crowns follow the resolved character's head and retain the human fallback", () => {
  const scene = Object.create(model.Scene.prototype);
  const rectangles = [];
  Object.assign(scene, {
    sprites: { "studio-assistant": {} },
    spriteFrameTops: { "studio-assistant": Array(21).fill(10) },
    settings: { subagent_style: "robot" },
    cosmetics: ["crown"],
    time: 0,
    stateAtTime: 0,
    paused: true,
    ctx: { save() {}, restore() {}, drawImage() {} },
    rect: (...args) => rectangles.push(args),
  });
  const child = { id: "child", kind: "subagent", status: "idle" };
  const humanKey = model.characterSpriteKey(child, {
    subagent_style: "people",
  });
  scene.sprites[humanKey] = {};
  scene.character(child, 10, 20, { moving: false });
  assert.equal(rectangles[0][1], 32, "crown follows the shorter robot's head");
  rectangles.length = 0;
  delete scene.sprites["studio-assistant"];
  scene.character(child, 10, 20, { moving: false });
  assert.equal(
    rectangles[0][1],
    24,
    "missing robot art keeps the human crown anchor",
  );
});
test("departed sessions release character state instead of leaking NPCs", () => {
  const scene = Object.create(model.Scene.prototype);
  scene.chars = new Map([
    ["old", {}],
    ["active", {}],
  ]);
  scene.update([{ id: "active" }], {}, null, null, "every");
  assert.deepEqual([...scene.chars.keys()], ["active"]);
});
test("walking never samples the typing or reading columns", () => {
  for (let distance = 0; distance < 60; distance++)
    assert.ok(
      [0, 1, 2].includes(
        model.characterFrame(
          { status: "working" },
          { moving: true, distance },
          0,
        ),
      ),
    );
});
test("working tool activity selects the actual sheet animation", () => {
  assert.equal(
    model.characterFrame(
      { status: "working", activity: "typing" },
      { moving: false },
      0,
    ),
    3,
  );
  assert.equal(
    model.characterFrame(
      { status: "working", tool: "read_file" },
      { moving: false },
      0,
    ),
    5,
  );
  assert.equal(
    model.characterFrame({ status: "idle" }, { moving: false }, 10),
    0,
  );
});
test("imported edge furniture stays inside the floor after viewport changes", () => {
  for (const grid of [
    { w: 344, h: 234 },
    { w: 208, h: 294 },
  ])
    for (const kind of [
      "sofa",
      "server",
      "shelf",
      "monstera",
      "coffee",
      "cooler",
      "lamp",
      "roundtable",
      "stool",
      "succulent",
      "planter",
      "whiteboard",
      "printer",
      "cart",
      "coatrack",
    ])
      for (const position of [0, 1]) {
        const b = model.propBounds({ kind, x: position, y: position }, grid);
        assert.ok(b.x >= 7 && b.y >= 28);
        assert.ok(b.x + b.w <= grid.w - 7);
        assert.ok(b.y + b.h <= grid.h - 10);
      }
});
test("furniture placement rejects overlap and walls while allowing open floor", () => {
  const grid = { w: 344, h: 262 },
    occupied = [{ x: 80, y: 80, w: 40, h: 40 }];
  assert.equal(
    model.placementAt("sofa", { x: 100, y: 120 }, grid, occupied, []).valid,
    false,
  );
  assert.equal(
    model.placementAt("sofa", { x: 5, y: 100 }, grid, [], []).valid,
    false,
  );
  const existing = [{ kind: "sofa", x: 0.5, y: 0.8 }];
  assert.equal(
    model.placementAt("server", { x: 195, y: 205 }, grid, [], existing).valid,
    false,
  );
  assert.equal(
    model.placementAt("server", { x: 270, y: 230 }, grid, occupied, existing)
      .valid,
    true,
  );
});
test("unlocked aquarium participates in the same decoration collision bounds", () => {
  const grid = { w: 344, h: 262 };
  const decor = model.defaultDecor(grid, ["fish_tank"]);
  assert.ok(decor.some((p) => p.kind === "FISH_TANK"));
  assert.equal(
    model.placementAt("cooler", { x: 272, y: 244 }, grid, decor, []).valid,
    false,
  );
  assert.equal(
    model.defaultDecor(grid, []).some((p) => p.kind === "FISH_TANK"),
    false,
  );
});
test("walking routes avoid props instead of cutting through their corners", () => {
  const start = { x: 32, y: 30 },
    target = { x: 148, y: 133 },
    grid = { w: 210, h: 262 };
  const occupied = [
    { x: 80, y: 48, w: 30, h: 65 },
    { x: 130, y: 76, w: 30, h: 30 },
  ];
  const route = model.officePath(start, target, grid, occupied);
  assert.ok(route && route.length);
  let previous = start;
  for (const p of route) {
    for (let i = 0; i <= 10; i++) {
      const x = previous.x + ((p.x - previous.x) * i) / 10,
        y = previous.y + ((p.y - previous.y) * i) / 10;
      for (const b of occupied)
        assert.ok(
          !(
            x > b.x - 4 &&
            x < b.x + b.w + 4 &&
            y > b.y - 4 &&
            y < b.y + b.h + 4
          ),
        );
    }
    previous = p;
  }
  assert.equal(previous.x, target.x);
  assert.equal(previous.y, target.y);
});
test("unreachable desks return no walk through solid furniture", () => {
  assert.equal(
    model.officePath({ x: 32, y: 30 }, { x: 148, y: 133 }, { w: 210, h: 238 }, [
      { x: 6, y: 70, w: 198, h: 16 },
    ]),
    null,
  );
});
test("fractional route origins remain bounded and all default desk rows are reachable", () => {
  for (const columns of [2, 4, 8]) {
    const grid = { w: Math.max(320, columns * 68 + 72), h: 338 };
    const seats = Array.from({ length: columns * 3 }, (_, i) => ({
      x: (grid.w - ((columns - 1) * 68 + 40)) / 2 + (i % columns) * 68,
      y: 60 + Math.floor(i / columns) * 76,
    }));
    for (const s of seats) {
      const obstacles = seats
        .filter((p) => p !== s)
        .map((p) => ({ x: p.x - 3, y: p.y - 6, w: 46, h: 27 }))
        .concat(model.defaultDecor(grid, []));
      const route = model.officePath(
        { x: 32.5, y: 30.5 },
        { x: s.x + 16, y: s.y + 13 },
        grid,
        obstacles,
      );
      assert.ok(route, `reachable desk ${s.x},${s.y}`);
      assert.ok(route.length < (grid.w * grid.h) / 16);
    }
  }
});
test("a desktop prop relocates clear of mobile desks without changing saved coordinates", () => {
  const items = [{ kind: "sofa", x: 185 / 344, y: 122 / 262 }];
  const saved = JSON.stringify(items);
  const grid = { w: 210, h: 338 };
  const occupied = [
    { x: 47, y: 35, w: 48, h: 56 },
    { x: 115, y: 35, w: 48, h: 56 },
    { x: 47, y: 111, w: 48, h: 56 },
    { x: 115, y: 111, w: 48, h: 56 },
    { x: 47, y: 187, w: 48, h: 56 },
    { x: 115, y: 187, w: 48, h: 56 },
    ...model.defaultDecor(grid, []),
  ];
  const result = model.resolveFurniture(items, grid, occupied);
  assert.equal(result.relocated, 1);
  assert.equal(result.unplaced, 0);
  const bounds = result.props[0].bounds;
  assert.ok(bounds && occupied.every((b) => !model.overlapsRect(bounds, b)));
  assert.equal(JSON.stringify(items), saved);
  assert.deepEqual(model.resolveFurniture(items, grid, occupied), result);
});
test("a full floor reports unplaced furniture while preserving editable settings", () => {
  const result = model.resolveFurniture(
    [{ kind: "sofa", x: 0.5, y: 0.5 }],
    { w: 210, h: 238 },
    [{ x: 0, y: 0, w: 210, h: 238 }],
  );
  assert.equal(result.unplaced, 1);
  assert.equal(result.props.length, 1);
  assert.equal(result.props[0].index, 0);
  assert.equal(result.props[0].bounds, null);
});
test("crowded furniture resolution stays bounded and avoids other custom props", () => {
  const grid = { w: 344, h: 2542 };
  const desks = Array.from({ length: 128 }, (_, i) => ({
    x: 46 + (i % 4) * 68,
    y: 35 + Math.floor(i / 4) * 76,
    w: 48,
    h: 56,
  }));
  const items = Array.from({ length: 24 }, () => ({
    kind: "server",
    x: 0.2,
    y: 0.5,
  }));
  const result = model.resolveFurniture(items, grid, desks);
  assert.equal(result.unplaced, 0);
  const occupied = [...desks];
  for (const prop of result.props) {
    assert.ok(occupied.every((b) => !model.overlapsRect(prop.bounds, b)));
    occupied.push(prop.bounds);
  }
  assert.ok(result.attempts <= 24 * 2048, "resolution search is bounded");
});
test("editing hit tests and placement use displayed furniture after relocation", () => {
  const scene = Object.create(model.Scene.prototype);
  scene.settings = {
    decorations: false,
    furniture: [{ kind: "sofa", x: 0.5, y: 0.5 }],
  };
  scene.grid = { w: 210, h: 238 };
  scene.resolvedFurniture = [
    { index: 0, kind: "sofa", bounds: { x: 150, y: 190, w: 40, h: 28 } },
  ];
  scene.hitBoxes = [];
  scene.movingIndex = null;
  scene.edit = "server";
  assert.equal(scene.propAt({ x: 160, y: 200 }), 0);
  assert.equal(scene.propAt({ x: 100, y: 110 }), -1);
  assert.equal(scene.placement({ x: 168, y: 217 }).valid, false);
  assert.equal(scene.placement({ x: 105, y: 119 }).valid, true);
});
function scenePaintFixture(width = 1100, height = 650) {
  model.devicePixelRatio = 1;
  const noop = () => {},
    handlers = new Map(),
    selected = [],
    rectangles = [],
    labels = [],
    measurements = [];
  const ctx = Object.fromEntries(
    [
      "setTransform",
      "clearRect",
      "fillRect",
      "save",
      "translate",
      "scale",
      "restore",
      "beginPath",
      "roundRect",
      "fill",
      "fillText",
    ].map((name) => [name, noop]),
  );
  ctx.fillText = (text, x, y) => labels.push([text, x, y]);
  ctx.measureText = (text) => {
    measurements.push(text);
    return { width: text.length * 7 };
  };
  const scene = Object.create(model.Scene.prototype);
  Object.assign(scene, {
    canvas: {
      style: {},
      clientWidth: width,
      clientHeight: height,
      width,
      height,
      getBoundingClientRect: () => ({ left: 0, top: 0 }),
      addEventListener: (name, handler) => handlers.set(name, handler),
      setPointerCapture: noop,
    },
    ctx,
    agents: [],
    settings: {
      max_chars: 4,
      theme: "default",
      show_labels: true,
      decorations: false,
      furniture: [],
    },
    cosmetics: [],
    sprites: {},
    chars: new Map(),
    filter: "every",
    zoom: 1,
    pan: { x: 0, y: 0 },
    paused: true,
    time: 0,
    edit: null,
    movingIndex: null,
    onSelect: (id) => selected.push(id),
    onPlace: noop,
    room: noop,
    rect: (...args) => rectangles.push(args),
    shadow: noop,
    text: noop,
  });
  scene.update(
    Array.from({ length: 6 }, (_, i) => ({
      id: "session-" + i,
      label: "Session " + i,
      status: "working",
      tool: "terminal",
    })),
    scene.settings,
    null,
    null,
    "every",
  );
  return { scene, handlers, selected, rectangles, labels, measurements };
}
test("nameplate status lines and edges select their session", () => {
  const { scene, handlers, selected } = scenePaintFixture();
  scene.draw(0);
  scene.bindInput();
  // Independent coordinates cover the lower status line and left label edge.
  for (const [x, y] of [
    [313.5, 241.4],
    [241, 218],
  ]) {
    const label = scene.labelBoxes[0];
    assert.ok(
      x > label.x &&
        x < label.x + label.w &&
        y > label.y &&
        y < label.y + label.h,
    );
    const event = {
      clientX: x,
      clientY: y,
      button: 0,
      isPrimary: true,
      pointerId: 1,
    };
    handlers.get("pointerdown")(event);
    handlers.get("pointerup")(event);
  }
  assert.deepEqual(selected, ["session-0", "session-0"]);
});

test("workstation rugs retain their bounds without rescanning every desk per row", () => {
  for (const width of [390, 1100])
    for (const count of [0, 1, 7, 128]) {
      const { scene, rectangles } = scenePaintFixture(width);
      scene.settings.show_labels = false;
      scene.desk = () => {};
      scene.update(
        Array.from({ length: count }, (_, i) => ({
          id: "session-" + i,
          platform: i % 2 ? "codex" : "claude",
        })),
        scene.settings,
        null,
        null,
        "claude",
      );
      const layout = scene.layout.bind(scene);
      let slotReads = 0;
      scene.layout = (...args) => {
        const room = layout(...args);
        for (const seat of room.workstations) {
          const slot = seat.slot;
          Object.defineProperty(seat, "slot", {
            get() {
              slotReads++;
              return slot;
            },
          });
        }
        return room;
      };
      scene.draw(0);
      const room = scene.grid;
      assert.ok(
        slotReads <= room.workstations.length,
        `${count} agents at ${width}px: rug work remains linear (${slotReads} slot reads)`,
      );
      const expected = [];
      for (let row = 0; row < room.rows; row++) {
        const seats = room.workstations.filter(
          (seat) => Math.floor(seat.slot / room.columns) === row,
        );
        const first = seats[0],
          last = seats.at(-1);
        expected.push(
          [first.x - 7, first.y - 10, last.x - first.x + 54, 40],
          [first.x - 5, first.y + 28, last.x - first.x + 50, 1],
        );
      }
      assert.deepEqual(
        rectangles.map((rect) => rect.slice(0, 4)),
        expected,
        "filtered occupants and vacant stations retain the same rug geometry",
      );
    }
});

test("compact nameplates skip hidden status text and restore it when zoomed in", () => {
  const { scene, labels, measurements } = scenePaintFixture();
  scene.desk = () => {};
  scene.agents.forEach((agent, index) => (agent.label = `A${index}`));
  scene.zoom = 0.5;
  scene.draw(0);
  assert.equal(scene.labelBoxes.length, 6);
  assert.ok(scene.labelBoxes.every((box) => box.h === 18));
  assert.equal(labels.length, 6);
  assert.deepEqual(
    measurements,
    scene.agents.map((agent) => agent.label),
  );
  labels.length = measurements.length = 0;
  scene.agents[0].status = "waiting";
  scene.zoom = 1;
  scene.draw(0);
  assert.equal(labels.length, 12);
  assert.ok(scene.labelBoxes.every((box) => box.h === 32));
  assert.ok(labels.some(([text]) => text === "Needs input"));
  assert.ok(labels.some(([text]) => text === "terminal"));
});

test("scene keyboard transitions ignore browser shortcuts and composition", () => {
  const handlers = new Map(),
    actions = [],
    scene = Object.create(model.Scene.prototype);
  Object.assign(scene, {
    canvas: {
      addEventListener: (name, handler) => handlers.set(name, handler),
    },
    settings: { furniture: [{ kind: "fern", x: 0.5, y: 0.5 }] },
    grid: { w: 200, h: 200 },
    edit: "move",
    movingIndex: 0,
    pointer: { x: 80, y: 80 },
    onPick: () => actions.push("pick"),
    onRemove: () => actions.push("remove"),
    onPlace: () => actions.push("place"),
    onSelect: () => actions.push("inspect"),
    list: () => [{ id: "alpha" }],
  });
  scene.bindInput();
  const keydown = (key, detail = {}) =>
    handlers.get("keydown")({
      key,
      preventDefault: () => actions.push("prevent"),
      ...detail,
    });
  for (const modifier of ["altKey", "ctrlKey", "metaKey", "isComposing"])
    for (const key of [" ", "Delete", "Backspace", "ArrowLeft", "Enter"]) {
      keydown(key, { [modifier]: true });
      assert.deepEqual(actions, [], `${modifier} + ${key} remains untouched`);
      assert.deepEqual(scene.pointer, { x: 80, y: 80 });
    }
  scene.edit = null;
  keydown("Enter", { metaKey: true });
  keydown("Enter", { isComposing: true });
  assert.deepEqual(actions, [], "modified Enter does not open an inspector");
  scene.edit = "move";
  keydown("ArrowRight", { shiftKey: true });
  assert.deepEqual(scene.pointer, { x: 88, y: 80 });
  keydown("Enter");
  keydown("Delete");
  keydown(" ");
  assert.deepEqual(actions, [
    "prevent",
    "prevent",
    "place",
    "prevent",
    "remove",
    "prevent",
    "pick",
  ]);
});

function animationClock() {
  const frames = [],
    visibility = { hidden: false },
    scene = Object.create(model.Scene.prototype);
  model.document = visibility;
  model.requestAnimationFrame = () => 1;
  Object.assign(scene, {
    time: 0,
    last: 0,
    paused: false,
    draw(dt) {
      frames.push({ dt, time: this.time });
    },
  });
  return { scene, frames, visibility };
}

test("scene time and travel use the same elapsed seconds at different display rates", () => {
  for (const hz of [30, 60, 120, 144]) {
    const { scene, frames } = animationClock();
    for (let frame = 0; frame <= hz * 2; frame++)
      scene.tick((frame * 1000) / hz);
    assert.ok(Math.abs(scene.time - 2) < 0.000001, `${hz} Hz scene clock`);
    assert.ok(
      Math.abs(frames.reduce((seconds, frame) => seconds + frame.dt, 0) - 2) <
        0.000001,
      `${hz} Hz movement clock matches sprite playback`,
    );
    assert.equal(frames.length, 61, `${hz} Hz paints at a steady 30 fps`);
    assert.ok(frames.every(({ dt }) => dt >= 0 && dt <= 0.1));
  }
});

test("scene resume starts a fresh frame without advancing through paused or hidden time", () => {
  const { scene, frames, visibility } = animationClock();
  scene.tick(100);
  scene.tick(140);
  const before = scene.time;
  scene.paused = true;
  scene.tick(160);
  scene.paused = false;
  scene.tick(10000);
  assert.equal(scene.time, before, "Pause does not become elapsed travel");
  assert.equal(frames.at(-1).dt, 0);
  scene.tick(10040);
  assert.ok(Math.abs(scene.time - before - 0.04) < 0.000001);
  visibility.hidden = true;
  scene.tick(10060);
  const hidden = scene.time;
  visibility.hidden = false;
  scene.tick(20000);
  assert.equal(
    scene.time,
    hidden,
    "Hidden time does not become elapsed travel",
  );
  assert.equal(frames.at(-1).dt, 0);
  scene.tick(20040);
  assert.ok(Math.abs(scene.time - hidden - 0.04) < 0.000001);
});

function walkingScene(path) {
  const scene = Object.create(model.Scene.prototype),
    seat = { a: { id: "arrival", status: "idle" }, x: 200, y: 100 },
    character = {
      x: 24,
      y: 0,
      distance: 0,
      moving: true,
      dir: "right",
      routeKey: "room:208:83",
      path,
    };
  Object.assign(scene, {
    ctx: {},
    settings: {},
    cosmetics: [],
    sprites: {},
    chars: new Map([[seat.a.id, character]]),
    navigationKey: "room",
    grid: { seats: [seat], workstations: [seat] },
    paused: false,
    relayout: false,
    dt: 0,
    time: 0,
    hitBoxes: [],
    walking: [],
    rect() {},
    shadow() {},
    character() {},
  });
  return { scene, seat, character };
}

test("pausing a walking arrival preserves its route and resumes from the same feet", () => {
  const { scene, seat, character } = walkingScene([
    { x: 28, y: 0 },
    { x: 28, y: 4 },
    { x: 32, y: 4 },
  ]);
  const before = JSON.stringify(character);
  scene.paused = true;
  scene.dt = 0.1;
  scene.desk(seat);
  assert.equal(JSON.stringify(character), before);
  scene.paused = false;
  scene.desk(seat);
  assert.equal(character.x, 28);
  assert.equal(character.y, 3);
  assert.equal(character.distance, 7);
  assert.equal(character.dir, "down");
  assert.equal(character.path.length, 2);
});

test("walking spends its elapsed travel across waypoints without corner stalls or redraw drift", () => {
  for (const hz of [10, 30, 60]) {
    const { scene, seat, character } = walkingScene(
      Array.from({ length: 100 }, (_, index) => ({
        x: 28 + index * 4,
        y: 0,
      })),
    );
    for (let frame = 0; frame < hz; frame++) {
      scene.dt = 1 / hz;
      scene.desk(seat);
      const before = JSON.stringify(character);
      scene.dt = 0;
      scene.desk(seat);
      assert.equal(JSON.stringify(character), before, "Repaint is not travel");
    }
    assert.ok(Math.abs(character.x - 94) < 0.000001, `${hz} Hz walking speed`);
    assert.ok(Math.abs(character.distance - 70) < 0.000001);
  }
});

test("long canvas labels use bounded measurements and never overflow tiny widths", () => {
  const scene = Object.create(model.Scene.prototype),
    drawn = [];
  let measurements = 0;
  scene.ctx = {
    measureText(value) {
      measurements++;
      return { width: Array.from(value).length * 2 };
    },
    fillText: (value) => drawn.push(value),
  };
  scene.text("🌱".repeat(1024), 0, 0, "#fff", 4, "center", 10);
  assert.deepEqual(drawn, ["🌱🌱🌱🌱…"]);
  assert.ok(measurements < 20);
  scene.text("Office", 0, 0, "#fff", 4, "center", 1);
  assert.equal(drawn.length, 1);
});

test("terminal state prioritizes live runs and keeps stable newest-run ties", () => {
  const scene = Object.create(model.Scene.prototype);
  scene.taskRunner = {
    enabled: true,
    connected: true,
    runs: [
      { status: "failed", created_at: 5 },
      { status: "succeeded", created_at: 5 },
      { status: "succeeded", created_at: 1 },
    ],
  };
  assert.equal(scene.taskTerminalState(), "failed");
  scene.taskRunner.runs.push({ status: "running", created_at: 0 });
  assert.equal(scene.taskTerminalState(), "running");
  scene.taskRunner.connected = false;
  assert.equal(scene.taskTerminalState(), "disconnected");
});

test("room artwork falls back as a pair when a surface disappears", () => {
  const scene = Object.create(model.Scene.prototype),
    painted = [];
  Object.assign(scene, {
    settings: { decorations: false },
    propHits: [],
    ctx: {
      createPattern: (source) => source,
      measureText: () => ({ width: 12 }),
    },
    rect: (...args) => painted.push(args[4]),
    image() {},
    text() {},
    drawPets() {},
  });
  scene.roomSurfaces = { floor: "oak-floor", wall: "oak-wall" };
  scene.room({ w: 320, h: 240 });
  assert.ok(painted.includes("oak-floor"));
  assert.ok(painted.includes("oak-wall"));
  painted.length = 0;
  scene.roomSurfaces = { wall: "slate-wall" };
  scene.room({ w: 320, h: 240 });
  assert.ok(!painted.includes("oak-wall"));
  assert.ok(!painted.includes("slate-wall"));
  assert.equal(scene.surfacePatterns, null);
});
