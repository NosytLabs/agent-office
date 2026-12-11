/* Canvas scene. Agent activity is observed; room toys have separate visual state. */
"use strict";
class OfficeScene {
  constructor(canvas, onSelect, onPlace) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.onSelect = onSelect;
    this.onPlace = onPlace;
    this.agents = [];
    this.settings = { ...DEFAULT_SETTINGS };
    this.cosmetics = [];
    this.sprites = {};
    this.spriteFrameTops = {};
    this.chars = new Map();
    this.assetErrors = [];
    this.loadedAssets = 0;
    this.focus = null;
    this.following = null;
    this.filter = "every";
    this.zoom = 1;
    this.roomView = false;
    this.pan = { x: 0, y: 0 };
    this.paused = matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.time = 0;
    this.edit = null;
    this.movingIndex = null;
    this.hitBoxes = [];
    this.propReactions = [];
    this.loadAssets();
    this.bindInput();
    this.resize = new ResizeObserver(() => {
      this.pan = { x: 0, y: 0 };
      this.hoverAt(null);
      this.draw(0);
    });
    this.resize.observe(canvas);
    document.addEventListener("visibilitychange", () =>
      this.resetFrameTiming(),
    );
    this.frame = requestAnimationFrame((t) => this.tick(t));
  }
  get paused() {
    return this.motionPaused === true;
  }
  set paused(value) {
    const paused = !!value;
    if (this.motionPaused === paused) return;
    this.motionPaused = paused;
    this.resetFrameTiming();
  }
  resetFrameTiming() {
    this.last = null;
    this.nextPaint = null;
    this.elapsed = 0;
  }
  runtimeSpriteSizes() {
    return {
      ...PROP_SIZES,
      clock: [10, 10],
      "desk-walnut": [40, 14],
      "desk-slate": [40, 14],
      ...Object.fromEntries(
        ["idle", "running", "finished", "disconnected"].map((state) => [
          "taskterminal-" + state,
          PROP_SIZES.taskterminal,
        ]),
      ),
      ...Object.fromEntries(
        [
          "studio-assistant",
          "moss-engineer",
          "orbit-courier",
          ...Array.from({ length: 6 }, (_, i) => "char" + i),
        ].map((key) => [key, [112, 96]]),
      ),
      DOOR: [32, 48],
      FISH_TANK: [32, 24],
      cat: [96, 96],
      blackcat: [96, 96],
      sleepcat: [24, 16],
    };
  }
  async loadAssets() {
    this.spriteAssetSource = "loading";
    try {
      const response = await fetch("assets/sprites/runtime/manifest.json", {
        cache: "no-store",
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new Error("Compact sprite manifest unavailable");
      const manifest = await response.json(),
        sizes = this.runtimeSpriteSizes();
      if (
        manifest.version !== 1 ||
        manifest.sourceCount !== 23 ||
        !/^[a-f0-9]{64}$/.test(manifest.imageSha256) ||
        !Number.isInteger(manifest.width) ||
        !Number.isInteger(manifest.height) ||
        manifest.width < 1 ||
        manifest.height < 1 ||
        manifest.width > 1024 ||
        manifest.height > 1024 ||
        !manifest.entries ||
        Object.keys(manifest.entries).length !== Object.keys(sizes).length
      )
        throw new Error("Invalid compact sprite manifest");
      for (const [key, [width, height]] of Object.entries(sizes)) {
        const rect = manifest.entries[key];
        if (
          !Array.isArray(rect) ||
          rect.length !== 4 ||
          !rect.every(Number.isInteger) ||
          rect[0] < 0 ||
          rect[1] < 0 ||
          rect[2] !== width ||
          rect[3] !== height ||
          rect[0] + width > manifest.width ||
          rect[1] + height > manifest.height
        )
          throw new Error("Invalid compact sprite: " + key);
      }
      const tops = {};
      for (const key of [
        "studio-assistant",
        "moss-engineer",
        "orbit-courier",
      ]) {
        const value = manifest.frameTops?.[key];
        if (
          !Array.isArray(value) ||
          value.length !== 21 ||
          !value.every((top) => Number.isInteger(top) && top >= 0 && top < 32)
        )
          throw new Error("Invalid character anchors: " + key);
        tops[key] = [...value];
      }
      const image = await new Promise((resolve, reject) => {
        const image = new Image();
        const finish = (error) => {
          clearTimeout(timer);
          image.onload = image.onerror = null;
          if (error) {
            image.removeAttribute("src");
            reject(error);
          } else resolve(image);
        };
        const timer = setTimeout(
          () => finish(new Error("Compact sprite image timed out")),
          // Cold transfers can exceed five seconds; avoid starting all source
          // sheet requests while a valid compact atlas is still downloading.
          15000,
        );
        image.onload = () => finish();
        image.onerror = () =>
          finish(new Error("Compact sprite image unavailable"));
        image.src =
          "assets/sprites/runtime/office.png?v=" + manifest.imageSha256;
      });
      if (
        image.naturalWidth !== manifest.width ||
        image.naturalHeight !== manifest.height
      )
        throw new Error("Compact sprite image dimensions differ");
      const sprites = {};
      for (const [key, rect] of Object.entries(manifest.entries)) {
        const canvas = document.createElement("canvas");
        [canvas.width, canvas.height] = rect.slice(2);
        const context = canvas.getContext("2d");
        context.imageSmoothingEnabled = false;
        context.drawImage(image, ...rect, 0, 0, canvas.width, canvas.height);
        sprites[key] = canvas;
      }
      // Publish one complete set; never mix partially decoded native/source art.
      this.sprites = sprites;
      this.spriteFrameTops = tops;
      this.loadedAssets = manifest.sourceCount;
      this.spriteAssetSource = "native";
      this.canvas.dispatchEvent(new Event("spritesready"));
      this.draw(0);
    } catch (error) {
      this.spriteAssetFallbackReason = error.message;
      this.loadSourceAssets();
    }
  }
  loadSourceAssets() {
    this.spriteAssetSource = "source";
    const load = (key, src, ready) => {
      const im = new Image();
      im.onload = () => {
        this.loadedAssets++;
        this.sprites[key] = im;
        if (ready) ready(im);
      };
      im.onerror = () => this.assetErrors.push(src);
      im.src = "assets/sprites/" + src;
    };
    for (let i = 0; i < 6; i++)
      load("char" + i, "characters/char_" + i + ".png", (im) => {
        if (im.width !== 112 || im.height !== 96)
          this.assetErrors.push("Invalid character dimensions: " + i);
      });
    for (const key of ["studio-assistant", "moss-engineer", "orbit-courier"])
      load(key + "-source", "characters/" + key + ".png", (im) => {
        this.normalizeCharacter(im, key);
      });
    for (const n of ["DOOR", "FISH_TANK"]) load(n, "furniture/" + n + ".png");
    load("cat", "pets/claudio.png");
    load("blackcat", "pets/gitcat.png");
    load("sleepcat", "pets/sleep_cat.png");
    load("jukebox-source", "furniture/jukebox.png", (im) => {
      this.normalizeProp(im, "jukebox", [0, 0, im.width, im.height]);
      this.canvas.dispatchEvent(new Event("spritesready"));
    });
    for (const [atlas, cells] of [
      ["studio", ["sofa", "server", "shelf", "monstera"]],
      ["utilities", ["coffee", "cooler", "lamp", "clock"]],
      ["decor", ["roundtable", "stool", "succulent", "planter"]],
      ["workshop", ["whiteboard", "printer", "cart", "coatrack"]],
      ["rewards", ["arcade", "recordplayer", "robot", "terrarium"]],
      ["signals", ["taskterminal", "statusbeacon", "petbed", "fern"]],
      [
        "workstations",
        ["desk-walnut", "desk-slate", "focusbooth", "filingcabinet"],
      ],
    ])
      load(atlas, "furniture/" + atlas + "-atlas.png", (im) => {
        // Normalize once; source image pixels never drive collision geometry.
        for (const [i, key] of cells.entries()) {
          const w = Math.floor(im.width / 2),
            h = Math.floor(im.height / 2);
          this.normalizeProp(im, key, [
            (i % 2) * w,
            Math.floor(i / 2) * h,
            w,
            h,
          ]);
        }
        this.canvas.dispatchEvent(new Event("spritesready"));
      });
    load("task-console-source", "furniture/task-console-atlas.png", (im) => {
      for (const [i, state] of [
        "idle",
        "running",
        "finished",
        "disconnected",
      ].entries()) {
        const w = Math.floor(im.width / 2),
          h = Math.floor(im.height / 2);
        this.normalizeProp(im, "taskterminal-" + state, [
          (i % 2) * w,
          Math.floor(i / 2) * h,
          w,
          h,
        ]);
      }
      this.canvas.dispatchEvent(new Event("spritesready"));
    });
  }
  normalizeCharacter(image, key) {
    // Generated poses share one scale and a grounded bottom-center anchor.
    // Keep source pixels intact; the renderer builds the native atlas once.
    const frames = [];
    let widest = 0,
      tallest = 0;
    for (let row = 0; row < 3; row++)
      for (let column = 0; column < 7; column++) {
        const sx = Math.round((column * image.width) / 7),
          sy = Math.round((row * image.height) / 3),
          width = Math.round(((column + 1) * image.width) / 7) - sx,
          height = Math.round(((row + 1) * image.height) / 3) - sy,
          sample = document.createElement("canvas");
        sample.width = width;
        sample.height = height;
        const context = sample.getContext("2d", { willReadFrequently: true });
        context.drawImage(image, sx, sy, width, height, 0, 0, width, height);
        const rgba = context.getImageData(0, 0, width, height).data;
        let left = width,
          right = -1,
          top = height,
          bottom = -1;
        for (let y = 0; y < height; y++)
          for (let x = 0; x < width; x++) {
            if (rgba[(y * width + x) * 4 + 3] <= 32) continue;
            left = Math.min(left, x);
            right = Math.max(right, x);
            top = Math.min(top, y);
            bottom = Math.max(bottom, y);
          }
        if (right < left) {
          this.assetErrors.push(
            "Empty character frame: " + key + ":" + frames.length,
          );
          return;
        }
        const w = right - left + 1,
          h = bottom - top + 1;
        widest = Math.max(widest, w);
        tallest = Math.max(tallest, h);
        frames.push({ sample, left, top, w, h, row, column });
      }
    const normalized = document.createElement("canvas"),
      scale = Math.min(14 / widest, 28 / tallest);
    normalized.width = 112;
    normalized.height = 96;
    const context = normalized.getContext("2d");
    context.imageSmoothingEnabled = false;
    const frameTops = [];
    for (const frame of frames) {
      const width = Math.max(1, Math.round(frame.w * scale)),
        height = Math.max(1, Math.round(frame.h * scale));
      frameTops.push(31 - height);
      context.drawImage(
        frame.sample,
        frame.left,
        frame.top,
        frame.w,
        frame.h,
        frame.column * 16 + Math.floor((16 - width) / 2),
        frame.row * 32 + 31 - height,
        width,
        height,
      );
    }
    this.sprites[key] = normalized;
    this.spriteFrameTops[key] = frameTops;
  }
  normalizeProp(image, key, region) {
    const [sx, sy, width, height] = region,
      sample = document.createElement("canvas");
    sample.width = width;
    sample.height = height;
    const source = sample.getContext("2d", { willReadFrequently: true });
    source.drawImage(image, sx, sy, width, height, 0, 0, width, height);
    const rgba = source.getImageData(0, 0, width, height).data;
    let left = width,
      top = height,
      right = -1,
      bottom = -1;
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        if (rgba[(y * width + x) * 4 + 3] <= 32) continue;
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
    if (right < left) {
      this.assetErrors.push("Empty prop: " + key);
      return;
    }
    const normalized = document.createElement("canvas");
    // The wall clock is built-in scenery, not an editable furniture item.
    const sizeKey = key.startsWith("taskterminal-") ? "taskterminal" : key,
      size =
        PROP_SIZES[sizeKey] ||
        (key === "clock"
          ? [10, 10]
          : key === "desk-walnut" || key === "desk-slate"
            ? [40, 14]
            : null);
    if (!size) {
      this.assetErrors.push("Unknown prop dimensions: " + key);
      return;
    }
    [normalized.width, normalized.height] = size;
    const target = normalized.getContext("2d");
    target.imageSmoothingEnabled = false;
    target.drawImage(
      sample,
      left,
      top,
      right - left + 1,
      bottom - top + 1,
      0,
      0,
      normalized.width,
      normalized.height,
    );
    this.sprites[key] = normalized;
  }
  update(agents, settings, progress, focus, filter) {
    // Bootstrap observed sessions at their stations. Subsequent arrivals may
    // walk; bounded planning keeps large rooms responsive without hiding agents.
    if (!this.initialIds) this.initialIds = new Set(agents.map((a) => a.id));
    const ids = new Set(agents.map((a) => a.id));
    for (const id of this.chars.keys()) if (!ids.has(id)) this.chars.delete(id);
    for (const id of this.initialIds)
      if (!ids.has(id)) this.initialIds.delete(id);
    this.agents = agents;
    this.settings = settings;
    this.assignedSeats();
    this.cosmetics = progress?.cosmetics || [];
    this.focus = focus;
    this.filter = filter;
    if (
      this.following &&
      !this.list().some((agent) => agent.id === this.following)
    )
      this.setFollowTarget(null);
    this.stateAtTime = this.time;
  }
  setFollowTarget(id) {
    if (this.following === id) return;
    this.following = id;
    this.onFollowChange?.(id);
  }
  followAgent(id) {
    if (id !== null && !this.list().some((agent) => agent.id === id))
      return false;
    this.setFollowTarget(id);
    if (id !== null) this.zoom = Math.max(1.75, this.zoom);
    this.draw();
    return true;
  }
  followCamera(room, width, height, scale) {
    if (!this.following) return;
    if (this.edit) {
      this.setFollowTarget(null);
      return;
    }
    const seat = room.seats.find(
      (candidate) => candidate.a.id === this.following,
    );
    if (!seat) {
      this.setFollowTarget(null);
      return;
    }
    const character = !this.relayout && this.chars.get(this.following),
      target = character
        ? { x: character.x + 8, y: character.y + 16 }
        : { x: seat.x + 16, y: seat.y - 1 },
      maxX = Math.max(0, (room.w * scale - width) / 2 + 12),
      maxY = Math.max(0, (room.h * scale - height) / 2 + 12);
    this.pan = {
      x: Math.max(-maxX, Math.min(maxX, (room.w / 2 - target.x) * scale)),
      y: Math.max(-maxY, Math.min(maxY, (room.h / 2 - target.y) * scale)),
    };
  }
  list() {
    return this.agents.filter(
      (a) => this.filter === "every" || platOf(a) === this.filter,
    );
  }
  assignedSeats() {
    const key = JSON.stringify(
      this.agents.map((a) => [a.id, agentPreference(a.id, this.settings).seat]),
    );
    if (key !== this.seatAssignmentKey) {
      const live = new Set(this.agents.map((a) => a.id));
      this.automaticHomes ||= new Map();
      this.automaticIds ||= new Set();
      for (const id of this.automaticHomes.keys())
        if (!live.has(id)) this.automaticHomes.delete(id);
      const seats = resolveAgentSeats(
        this.agents,
        this.settings,
        this.automaticHomes,
        this.automaticIds,
      );
      this.agentSeats = new Map(seats.map(({ a, slot }) => [a.id, slot]));
      this.automaticIds = new Set();
      for (const { a, slot } of seats) {
        if (agentPreference(a.id, this.settings).seat === slot) continue;
        this.automaticHomes.set(a.id, slot);
        this.automaticIds.add(a.id);
      }
      // Homes belong to this open view, not persisted preferences. Do not
      // replace one with an optimistic explicit move: a failed save or Reset
      // must be able to reclaim the old home if it is still free.
      this.seatAssignmentKey = key;
    }
    return this.agents
      .map((a) => ({ a, slot: this.agentSeats.get(a.id) }))
      .sort((one, two) => one.slot - two.slot);
  }
  seatOptions() {
    const seats = this.assignedSeats();
    const occupants = new Map(seats.map(({ a, slot }) => [slot, a]));
    const count = Math.min(
      AGENT_PREFERENCE_LIMIT,
      Math.max(8, (seats.at(-1)?.slot ?? -1) + 2),
    );
    return Array.from({ length: count }, (_, slot) => {
      const a = occupants.get(slot);
      return {
        slot,
        agentId: a?.id ?? null,
        label: a ? a.label || a.id : "Available",
      };
    });
  }
  agentPreferencePatch(id, changes) {
    const fail = (code, error) => ({ ok: false, code, error });
    if (!validAgentPreferenceId(id) || !this.agents.some((a) => a.id === id))
      return fail("missing", "This session has left the office.");
    if (!normalizeAgentPreference(changes))
      return fail("invalid", "Choose a supported appearance and workstation.");
    const preferences = normalizeAgentPreferences(
      this.settings.agent_preferences ?? {},
    );
    if (!preferences)
      return fail("invalid", "Saved agent preferences are invalid.");
    // Validate occupancy against every active session, including filtered ones,
    // before producing any replacement map. The normal save queue owns commit.
    if (Object.hasOwn(changes, "seat") && changes.seat !== null) {
      const occupant = this.assignedSeats().find(
        ({ slot }) => slot === changes.seat,
      );
      if (occupant && occupant.a.id !== id)
        return fail(
          "occupied",
          "That workstation is occupied. Choose an available workstation.",
        );
    }
    const preference = normalizeAgentPreference({
      ...agentPreference(id, this.settings),
      ...changes,
    });
    const entries = Object.entries(preferences).filter(
      ([agentId]) => agentId !== id,
    );
    if (Object.keys(preference).length) entries.push([id, preference]);
    if (entries.length > AGENT_PREFERENCE_LIMIT)
      return fail(
        "limit",
        "The office already has preferences for 128 sessions. Reset an existing preference first.",
      );
    return {
      ok: true,
      patch: { agent_preferences: Object.fromEntries(entries) },
    };
  }
  layout(width, viewportAspect = 0) {
    const narrow = width < 600 && !(this.roomView && viewportAspect > 1.5),
      assigned = this.assignedSeats(),
      max = narrow ? 2 : this.settings.max_chars || DEFAULT_SETTINGS.max_chars;
    const capacity = Math.max(
      this.agents.length,
      (assigned.at(-1)?.slot ?? -1) + 1,
    );
    // Columns describe the physical floor, not the current session count.
    // A new arrival occupies an existing desk without recentering its peers.
    const columns = Math.max(1, max);
    const rows = Math.max(1, Math.ceil(capacity / columns));
    const w = Math.max(narrow ? 210 : 320, columns * 68 + 72),
      // Keep a single desktop row close to its lounge. Narrow floors already
      // fit by width, so retain their height instead of adding letterboxing.
      h = Math.max(narrow ? 238 : 210, rows * 76 + 110);
    const start = (w - ((columns - 1) * 68 + 40)) / 2;
    const seats = assigned
      .filter(({ a }) => this.filter === "every" || platOf(a) === this.filter)
      .map(({ a, slot }) => ({
        a,
        slot,
        x: start + (slot % columns) * 68,
        y: 60 + Math.floor(slot / columns) * 76,
      }));
    const visible = new Map(seats.map((seat) => [seat.slot, seat]));
    const workstations = Array.from(
      { length: rows * columns },
      (_, slot) =>
        visible.get(slot) || {
          slot,
          x: start + (slot % columns) * 68,
          y: 60 + Math.floor(slot / columns) * 76,
        },
    );
    return { w, h, seats, workstations, columns, rows };
  }
  tick(t) {
    if (document.hidden) this.resetFrameTiming();
    else {
      const dt = Number.isFinite(this.last)
        ? Math.max(0, Math.min(0.1, (t - this.last) / 1000))
        : 0;
      this.last = t;
      if (!this.paused) this.elapsed += dt;
      if (this.nextPaint === null || t + 0.001 >= this.nextPaint) {
        const interval = 1000 / (this.paused ? 8 : 30),
          lag = this.nextPaint === null ? 0 : Math.max(0, t - this.nextPaint),
          elapsed = this.paused ? 0 : Math.min(0.1, this.elapsed);
        // Keep the fractional frame remainder at 60/120/144 Hz, while sharing
        // one elapsed duration between travel and all sprite playback.
        this.nextPaint = t + interval - (lag % interval);
        this.elapsed = 0;
        this.time += elapsed;
        this.draw(elapsed);
      }
    }
    this.frame = requestAnimationFrame((n) => this.tick(n));
  }
  rect(x, y, w, h, color) {
    const g = this.ctx;
    g.fillStyle = color;
    g.fillRect(Math.round(x), Math.round(y), w, h);
  }
  text(text, x, y, color, size = 4, align = "left", maxWidth = Infinity) {
    const g = this.ctx;
    g.fillStyle = color;
    g.font = size + "px ui-monospace,monospace";
    g.textAlign = align;
    if (Number.isFinite(maxWidth) && g.measureText(text).width > maxWidth) {
      if (g.measureText("…").width > maxWidth) return;
      const letters = Array.from(String(text));
      let low = 0,
        high = letters.length - 1;
      // The scene uses a monospace font. Search prefix lengths rather than
      // measuring every shorter string on each animation frame.
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if (
          g.measureText(letters.slice(0, mid).join("") + "…").width <= maxWidth
        )
          low = mid;
        else high = mid - 1;
      }
      text = letters.slice(0, low).join("") + "…";
    }
    g.fillText(text, x, y);
  }
  image(key, x, y, w, h) {
    const im = this.sprites[key];
    if (!im) return false;
    this.ctx.drawImage(im, Math.round(x), Math.round(y), w, h);
    return true;
  }
  previewSprite(key) {
    return this.sprites[key];
  }
  setTaskRunnerState(detail) {
    this.taskRunner =
      detail && detail.enabled === true
        ? {
            enabled: true,
            connected: detail.connected === true,
            runs: Array.isArray(detail.runs)
              ? detail.runs.map((run) => ({
                  status: run?.status,
                  finished_at: run?.finished_at,
                  created_at: run?.created_at,
                  exit_code: run?.exit_code,
                }))
              : [],
          }
        : null;
    this.draw(0);
  }
  taskTerminalState() {
    const runner = this.taskRunner;
    if (!runner?.enabled) return null;
    if (!runner.connected) return "disconnected";
    // Running work wins; otherwise retain the newest run in one pass.
    // This method is also called by the canvas while painting room props.
    let latest = null;
    for (const run of runner.runs) {
      if (run.status === "running") return "running";
      if (
        !latest ||
        (Number(run.created_at) || 0) > (Number(latest.created_at) || 0)
      )
        latest = run;
    }
    // A successful exit gets the steady check state. This records process
    // exit only and does not claim that the resulting work was verified.
    if (latest?.status === "succeeded") return "finished";
    if (latest?.status === "failed") return "failed";
    return "idle";
  }
  taskTerminalSpriteKey() {
    const state = this.taskTerminalState(),
      generated =
        state && "taskterminal-" + (state === "failed" ? "idle" : state);
    // The established signals atlas is a deterministic fallback if the
    // optional four-state source is unavailable or the runner is disabled.
    return generated && this.sprites[generated] ? generated : "taskterminal";
  }
  shadow(x, y, w) {
    this.rect(x + 2, y, w - 4, 2, "#10182745");
  }
  reactToProp(kind, target) {
    const hit = target || this.propHits?.find((item) => item.kind === kind);
    if (!hit) return false;
    const key = kind + ":" + Math.round(hit.x) + ":" + Math.round(hit.y);
    this.propReactions = (this.propReactions || []).filter(
      (item) => item.key !== key && this.time - item.started < 4,
    );
    this.propReactions.push({
      key,
      kind,
      x: hit.x,
      y: hit.y,
      started: this.time,
    });
    this.propReactions = this.propReactions.slice(-24);
    this.draw(0);
    return true;
  }
  propReaction(kind, x, y) {
    const reaction = (this.propReactions || []).find(
      (item) => item.kind === kind && item.x === x && item.y === y,
    );
    if (!reaction) return null;
    const age = this.time - reaction.started;
    return age >= 0 && age < 4 ? age : null;
  }
  propUsesSpriteDetails() {
    return false;
  }
  prop(kind, x, y, w, h) {
    const spriteDetails = this.propUsesSpriteDetails(kind),
      reaction = this.propReaction(kind, x, y),
      plant = ["monstera", "succulent", "planter", "fern"].includes(kind),
      sway =
        plant && reaction !== null && !spriteDetails
          ? Math.round(Math.sin(reaction * 5) * (1 - reaction / 4))
          : 0;
    this.image(
      kind === "taskterminal" ? this.taskTerminalSpriteKey() : kind,
      x + sway,
      y,
      w,
      h,
    );
    if (Object.hasOwn(PROP_HINTS, kind))
      this.propHits.push({ kind, x, y, w, h });
    if (spriteDetails) return;
    const r = this.rect.bind(this),
      pulse = Math.floor(this.time * 3) % 2;
    if (kind === "server") {
      r(x + w * 0.26, y + h * 0.34, 2, 1, pulse ? "#b1d5b5" : "#729e98");
    } else if (kind === "statusbeacon") {
      // Neutral while disconnected or without a recorded waiting session.
      // An illuminated beacon is an observed request, never inferred health.
      const waiting =
        this.observerConnected &&
        this.agents.some((agent) => agent.status === "waiting");
      r(
        x + w * 0.4,
        y + h * 0.2,
        3,
        3,
        waiting ? (pulse ? "#f3c17b" : "#d99d5c") : "#8c989b",
      );
    } else if (kind === "taskterminal" && !this.taskTerminalState()) {
      // Cursor animation is decoration; actual task state lives in the panel.
      if (pulse) r(x + w * 0.29, y + h * 0.13, 2, 1, "#b1d5b5");
    } else if (
      kind === "taskterminal" &&
      this.taskTerminalState() === "running"
    ) {
      // A two-frame activity lamp indicates a live process without claiming
      // progress. Scene time freezes this with Pause and reduced motion.
      r(x + w * 0.72, y + h * 0.12, 2, 2, pulse ? "#9fe0c5" : "#568d84");
    } else if (
      kind === "taskterminal" &&
      this.taskTerminalState() === "failed"
    ) {
      // A failed exit stays on the neutral console with one steady error lamp.
      r(x + w * 0.72, y + h * 0.12, 2, 2, "#d9826b");
    } else if (kind === "lamp") {
      if (this.settings.room_lights !== false) {
        r(x - 4, y + h * 0.23, w + 8, h * 0.55, "#f4cc7017");
        r(x + w * 0.33, y + h * 0.23, w * 0.38, 2, "#f9df9d");
      } else r(x + w * 0.13, y + h * 0.05, w * 0.76, h * 0.35, "#15223680");
    } else if (kind === "arcade") {
      r(x + w * 0.27, y + h * 0.21, w * 0.5, h * 0.2, "#162b38");
      r(
        x + w * (0.31 + (Math.sin(this.time * 1.4) + 1) * 0.12),
        y + h * 0.35,
        5,
        1,
        "#94d4c2",
      );
      r(x + w * 0.36, y + h * 0.27, 2, 1, "#94d4c2");
      r(
        x + w * (0.38 + Math.sin(this.time * 1.4) * 0.13),
        y + h * 0.2,
        1,
        1,
        "#eed6a0",
      );
    } else if (
      (kind === "jukebox" ||
        (kind === "recordplayer" && this.cosmetics.includes("vinyl_spin"))) &&
      this.musicPlaying
    ) {
      for (let i = 0; i < 3; i++)
        r(
          x + w * 0.4 + i * 2,
          y + h * 0.58 - ((pulse + i) % 3),
          1,
          2 + ((pulse + i) % 3),
          "#bad7af",
        );
    } else if (
      kind === "robot" &&
      (reaction !== null || this.cosmetics.includes("robot_wave"))
    ) {
      r(x + w * 0.34, y + h * 0.24, 2, pulse ? 1 : 2, "#b1e1cc");
      r(x + w * 0.55, y + h * 0.24, 2, pulse ? 1 : 2, "#b1e1cc");
      r(x + w * 0.84, y + h * 0.5 - pulse * 3, 2, 3, "#ecdec3");
    } else if (
      kind === "terrarium" &&
      (reaction !== null || this.cosmetics.includes("terrarium_glow"))
    ) {
      r(
        x + w * 0.55 + Math.sin(this.time) * 3,
        y + h * 0.35 + Math.cos(this.time * 0.8) * 3,
        1,
        1,
        "#f0d899",
      );
    } else if (kind === "FISH_TANK") {
      r(
        x + 5 + ((this.time * 2) % Math.max(1, w - 10)),
        y + 7,
        2,
        1,
        "#f2c18c",
      );
    }
    if (reaction !== null) {
      const age = reaction;
      if (kind === "coffee") {
        r(x + w * 0.62, y + h * 0.5, 4, 4, "#efdec0");
        r(x + w * 0.62 + 1, y + h * 0.5, 2, 1, "#624532");
        for (let i = 0; i < 3; i++) {
          const rise = (age * 5 + i * 3) % 10;
          r(
            x + w * 0.7 + Math.sin(age * 3 + i),
            y + h * 0.44 - rise,
            1,
            2,
            "#f4ecd6aa",
          );
        }
      } else if (kind === "cooler") {
        r(
          x + w * 0.44,
          y + h * 0.66,
          1,
          2 + (Math.floor(age * 10) % 4),
          "#9ee1ef",
        );
        r(x + w * 0.3, y + h * 0.83, 4, 3, "#d6ecf0");
      } else if (plant) {
        for (let i = 0; i < 4; i++)
          r(
            x + w * 0.25 + i * w * 0.15,
            y - 2 + ((age * 8 + i * 3) % 9),
            1,
            2,
            "#9fdde9",
          );
      } else if (kind === "robot") {
        this.text("hi!", x + w / 2, y - 3, "#d1e6c6", 5, "center");
      } else if (kind === "sofa") {
        this.text(
          "z",
          x + w * 0.68,
          y + h * 0.1 - ((age * 2) % 6),
          "#dfd9c8",
          5,
        );
      } else if (kind === "terrarium") {
        for (let i = 0; i < 4; i++)
          r(
            x + w * 0.5 + Math.sin(age * 2 + i * 1.7) * w * 0.25,
            y + h * 0.48 + Math.cos(age + i * 2) * h * 0.22,
            1,
            1,
            "#ffe3a1",
          );
      }
    }
  }
  room(g) {
    const { w, h } = g,
      t = THEMES.find((x) => x.id === this.settings.theme) || THEMES[0],
      r = this.rect.bind(this),
      dark = isNight(this.settings);
    r(4, 7, w, h, "#070a1255");
    r(0, 0, w, h, t.trim);
    r(3, 3, w - 6, h - 6, t.floor);
    const surfaces = this.roomSurfaces;
    if (this.surfacePatternSource !== surfaces) {
      this.surfacePatternSource = surfaces;
      this.surfacePatterns =
        surfaces?.floor && surfaces?.wall
          ? {
              floor: this.ctx.createPattern(surfaces.floor, "repeat"),
              wall: this.ctx.createPattern(surfaces.wall, "repeat"),
            }
          : null;
    }
    const patterns = this.surfacePatterns;
    const usePatterns = patterns?.floor && patterns?.wall;
    if (usePatterns) {
      r(4, 28, w - 8, h - 34, patterns.floor);
    }
    // Original themes remain available when optional surfaces are unavailable.
    else
      for (let y = 28; y < h - 6; y += 7) {
        r(4, y, w - 8, 6, Math.round(y / 7) % 2 ? t.plank : t.floor);
        r(4, y + 6, w - 8, 1, t.seam);
        for (let x = (Math.round(y / 7) % 2) * 18 + 4; x < w - 4; x += 36)
          r(x, y, 1, 6, t.seam);
      }
    r(
      3,
      3,
      w - 6,
      23,
      usePatterns ? patterns.wall : t.wall,
    );
    r(3, 24, w - 6, 3, t.trim);
    r(3, 27, w - 6, 2, "#15182430");
    this.image("DOOR", 12, 5, 14, 23);
    this.image("clock", 34, 8, 10, 10);
    // A visible wall switch also works when room decorations are hidden.
    r(w - 17, 11, 7, 10, "#ded7c6");
    r(
      w - 15,
      this.settings.room_lights === false ? 15 : 13,
      3,
      4,
      this.settings.room_lights === false ? "#73828c" : "#f4d295",
    );
    this.propHits.push({ kind: "light_switch", x: w - 19, y: 9, w: 11, h: 14 });
    const windowWidth = w < 260 ? 32 : 40;
    for (const x of w < 260 ? [48, w - 59] : [w * 0.29, w * 0.69]) {
      r(x, 6, windowWidth, 17, t.trim);
      r(x + 2, 7, windowWidth - 4, 14, dark ? "#243854" : "#b5d4db");
      r(x + 4, 8, 2, 10, dark ? "#67768c" : "#d8e9e6");
      r(x + windowWidth / 2 - 1, 7, 2, 14, t.trim);
      r(x, 22, windowWidth, 2, t.trim);
      if (dark) {
        r(x + 9, 10, 1, 1, "#e8cf93");
        r(x + windowWidth - 11, 9, 1, 1, "#e8cf93");
      } else {
        r(x + windowWidth - 17, 10, 8, 1, "#e6f0e8");
      }
    }
    r(w / 2 - 26, 7, 52, 14, "#26313a");
    const signName = this.settings.room_name || "AGENT OFFICE";
    // Shrink the sign lettering before truncating it: room names may run
    // to 48 characters, far more than the plaque fits at full size.
    let signSize = 4;
    this.ctx.font = signSize + "px ui-monospace,monospace";
    while (signSize > 2 && this.ctx.measureText(signName).width > 48) {
      signSize -= 0.5;
      this.ctx.font = signSize + "px ui-monospace,monospace";
    }
    this.text(signName, w / 2, 16, "#e9d4a4", signSize, "center", 48);
    r(4, h - 8, w - 8, 4, t.trim);
    r(4, 28, 2, h - 36, t.trim);
    r(w - 6, 28, 2, h - 36, t.trim);
    if (this.settings.decorations) {
      // Break area remains separate from the desk rows at every viewport.
      const by = h - 46;
      r(18, by - 10, 85, 42, t.rug);
      r(21, by - 7, 79, 1, t.accent);
      r(21, by + 28, 79, 1, t.accent);
      for (const p of defaultDecor(g, this.cosmetics))
        this.prop(p.kind, p.x, p.y, p.w, p.h);
      if (
        this.settings.room_lights !== false &&
        this.cosmetics.includes("storm_lamp")
      )
        this.rect(68, h - 54, 4, 2, "#efb481");
    }
    for (const item of this.resolvedFurniture || []) {
      const b = item.bounds;
      if (!b) continue;
      this.prop(item.kind, b.x, b.y, b.w, b.h);
      if (item.index === this.movingIndex) {
        this.ctx.strokeStyle = "#e9ca8e";
        this.ctx.lineWidth = 1;
        this.ctx.strokeRect(b.x - 2, b.y - 2, b.w + 4, b.h + 4);
      }
    }
    this.drawPets(g);
    if (dark) {
      r(3, 3, w - 6, h - 6, "#111d3a35");
    }
  }
  drawPets(grid) {
    const enabled =
      this.settings.decorations && this.settings.show_pets !== false;
    const beds = (this.resolvedFurniture || []).filter(
      (item) => item.kind === "petbed" && item.bounds,
    );
    const bedBounds = new Set(beds.map((item) => item.bounds));
    if (typeof OfficePetController === "function")
      this.petWorld ||= new OfficePetController(officePath);
    const world = {
      w: grid.w,
      h: grid.h,
      key: this.navigationKey + JSON.stringify(this.furnitureObstacles || []),
      blocked: [
        ...(this.navigationProps || []).filter(
          (bounds) => !bedBounds.has(bounds),
        ),
        ...(this.furnitureObstacles || []),
      ],
      beds: beds.map((item) => ({
        id: `bed:${item.index}:${item.bounds.x}:${item.bounds.y}`,
        x: item.bounds.x + item.bounds.w / 2,
        y: item.bounds.y + item.bounds.h / 2 + 3,
      })),
      agents: (grid.seats || []).map((s) => ({
        id: s.a.id,
        status: s.a.status,
        quiet: s.a.quiet,
        recorded_status: s.a.recorded_status,
        x: s.x + 20,
        y: s.y + 13,
      })),
      homes: {
        cat: { x: 58, y: grid.h - 18 },
        blackcat: { x: grid.w - 68, y: grid.h - 18 },
      },
    };
    this.petViews = this.petWorld
      ? this.petWorld.step(this.dt, world, {
          enabled,
          secondCat: this.cosmetics.includes("gitcat"),
          roam: this.settings.pets_roam !== false,
          paused:
            this.paused ||
            matchMedia("(prefers-reduced-motion: reduce)").matches,
          hidden: document.hidden,
        })
      : [];
    for (const pet of this.petViews)
      this.pet(pet.x, pet.y, pet.key === "blackcat", pet);
    // The sofa sleeper remains its earned decoration, not an extra roaming pet.
    if (enabled && this.cosmetics.includes("office_cat"))
      this.image("sleepcat", 34, grid.h - 36, 18, 12);
  }
  pet(x, y, black = false, behavior = {}) {
    const sheet = this.sprites[black ? "blackcat" : "cat"];
    if (!sheet) return;
    const key = black ? "blackcat" : "cat";
    const active = this.petActive === key && this.petUntil > this.time;
    // Verified front-idle alpha bounds in the existing 96x96 sheets. Native
    // walk ranges are unverified; movement changes position/facing, not frames.
    const [sx, sy, sw, sh, width, height] = black
      ? [3, 12, 9, 17, 8, 15]
      : [2, 11, 12, 20, 9, 15];
    const left = Math.round(x - width / 2),
      top = Math.round(y - height);
    const g = this.ctx;
    g.save();
    if (behavior.facing < 0) {
      g.translate(left + width, top);
      g.scale(-1, 1);
      g.drawImage(sheet, sx, sy, sw, sh, 0, 0, width, height);
    } else g.drawImage(sheet, sx, sy, sw, sh, left, top, width, height);
    g.restore();
    if (behavior.mode === "sleep" && !behavior.moving)
      this.text("z", x + 6, y - 15, "#afc4cf", 5, "center");
    if (active) {
      this.text("♥", x, y - 17, "#ecad98", 6, "center");
      const name =
        this.settings.pet_names?.[black ? "cat2" : "cat1"] ||
        (black ? "Gitcat" : "Claudio");
      this.text(name.slice(0, 16), x, y + 8, "#f0ddbe", 4, "center");
    }
    this.petHits.push({
      key,
      x: left - 3,
      y: top - 2,
      w: width + 6,
      h: height + 4,
    });
  }
  petCat(key) {
    if (
      !this.settings.decorations ||
      this.settings.show_pets === false ||
      !["cat", "blackcat"].includes(key) ||
      !this.petViews?.some((p) => p.key === key)
    )
      return;
    if (key === "blackcat" && !this.cosmetics.includes("gitcat")) return;
    this.petWorld?.hold(key);
    this.petActive = key;
    this.petUntil = this.time + 1.5;
    this.onPet?.(key);
  }
  desk(s) {
    const { x, y, a } = s,
      g = this.ctx,
      r = this.rect.bind(this),
      t = THEMES.find((t) => t.id === this.settings.theme) || THEMES[0];
    if (this.settings.layout === "bullpen") {
      r(x - 3, y - 12, 46, 2, t.trim);
      r(x - 4, y - 12, 2, 36, t.trim);
    }
    this.shadow(x, y + 21, 42);
    const deskStyle = this.settings.desk_style || DEFAULT_SETTINGS.desk_style;
    const deskLeg = deskStyle === "slate" ? "#525e65" : "#453b3b";
    r(x + 3, y + 10, 3, 11, deskLeg);
    r(x + 34, y + 10, 3, 11, deskLeg);
    // Chair and backrest precede the character; desktop occludes the legs.
    r(x + 9, y - 3, 14, 13, "#303a43");
    r(x + 11, y - 5, 10, 3, "#596570");
    r(x + 10, y + 10, 12, 3, "#26313a");
    let c;
    if (a) {
      const target = { x: x + 8, y: y - 17 };
      c = this.chars.get(a.id);
      if (!c) {
        const seated = this.initialIds?.delete(a.id) || this.paused;
        c = {
          x: seated ? target.x : 24,
          y: seated ? target.y : 0,
          distance: 0,
          path: [],
        };
        this.chars.set(a.id, c);
      }
      const routeKey = this.navigationKey + ":" + target.x + ":" + target.y;
      if (c.routeKey !== routeKey) {
        c.routeKey = routeKey;
        if (
          this.relayout ||
          this.grid.seats.length > 16 ||
          !this.routeBudget ||
          (c.x === target.x && c.y === target.y)
        ) {
          c.path = [];
          c.x = target.x;
          c.y = target.y;
        } else {
          this.routeBudget--;
          const occupied = [
            ...this.grid.workstations
              .filter((s) => s.a?.id !== a.id)
              .map((s) => ({ x: s.x - 3, y: s.y - 6, w: 46, h: 27 })),
            ...this.navigationProps,
          ];
          const route = officePath(
            { x: c.x + 8, y: c.y + 30 },
            { x: target.x + 8, y: target.y + 30 },
            this.grid,
            occupied,
          );
          c.path = route?.map((p) => ({ x: p.x - 8, y: p.y - 30 })) || [];
          if (!route) {
            c.x = target.x;
            c.y = target.y;
          }
        }
      }
      if (this.relayout) {
        c.x = target.x;
        c.y = target.y;
        c.path = [];
        c.moving = false;
      }
      let remaining = this.paused
        ? 0
        : 70 *
          Math.max(0, Math.min(0.1, Number.isFinite(this.dt) ? this.dt : 0));
      // Path cells are only four pixels apart. Spend the full frame's travel
      // across them instead of adding a stationary frame at every waypoint.
      for (
        let count = 0;
        count < 8 && c.path?.length && remaining > 0;
        count++
      ) {
        const waypoint = c.path[0],
          dx = waypoint.x - c.x,
          dy = waypoint.y - c.y,
          d = Math.hypot(dx, dy),
          step = Math.min(d, remaining);
        if (d > 0) {
          c.x += (dx / d) * step;
          c.y += (dy / d) * step;
          c.distance += step;
          remaining -= step;
          c.dir =
            Math.abs(dx) > Math.abs(dy)
              ? dx < 0
                ? "left"
                : "right"
              : dy < 0
                ? "up"
                : "down";
        }
        if (d <= step) {
          c.x = waypoint.x;
          c.y = waypoint.y;
          c.path.shift();
        }
      }
      c.moving = !!c.path?.length;
      if (!c.moving) {
        c.x = target.x;
        c.y = target.y;
      }
      // Stationary characters use their observed activity frames. Moving sprites
      // advance the four-frame walk cycle by distance travelled.
      if (!c.moving) this.character(a, c.x, c.y, c);
    }
    const desktop = this.sprites["desk-" + deskStyle];
    if (desktop) g.drawImage(desktop, x, y + 7, 40, 14);
    else {
      r(x, y + 7, 40, 2, "#d6b17b");
      r(x, y + 9, 40, 8, "#b18b63");
      r(x, y + 17, 40, 3, "#795b4b");
      r(x + 1, y + 10, 38, 1, "#c39a6b");
    }
    r(x + 9, y + 8, 13, 4, "#343c46");
    r(x + 10, y + 9, 10, 1, "#829091");
    r(x + 25, y + 10, 3, 3, "#ded6bb");
    r(x + 25, y - 6, 13, 13, "#23313c");
    r(x + 26, y - 5, 11, 10, "#19292e");
    r(x + 29, y + 7, 5, 2, "#34414a");
    const col = a ? STATUS_COLORS[a.status] || STATUS_COLORS.idle : "#687d83";
    const active = a?.status === "working";
    r(x + 27, y - 3, 7, 1, col);
    r(x + 27, y, 5, 1, active ? "#9dcab7" : "#506566");
    r(
      x + 27,
      y + 2,
      active ? (Math.floor(this.time * 3) % 3) + 3 : 3,
      1,
      "#6c9d94",
    );
    if (this.cosmetics.includes("gold_monitor"))
      r(x + 25, y - 6, 13, 1, "#d8b56d");
    if (this.cosmetics.includes("mug")) {
      r(x + 3, y + 7, 3, 4, "#dbb794");
      r(x + 6, y + 8, 1, 2, "#dbb794");
    }
    if (this.cosmetics.includes("fern")) {
      r(x + 1, y + 4, 5, 3, "#a77552");
      r(x + 2, y, 3, 5, "#829966");
      r(x, y + 1, 7, 2, "#95aa75");
    }
    if (a?.status === "waiting") {
      r(x + 11, y - 28, 10, 9, "#f0b19d");
      r(x + 15, y - 19, 2, 2, "#f0b19d");
      this.text("!", x + 16, y - 21, "#382d33", 7, "center");
    }
    if (a?.status === "done") {
      const failed = String(a.detail || "").startsWith("⚠ ");
      this.text(
        failed ? "!" : "✓",
        x + 16,
        y - 17,
        failed ? "#f0b19d" : "#c1d9aa",
        7,
        "center",
      );
    }
    if (a && this.focus === a.id) {
      g.strokeStyle = "#edd1a0";
      g.lineWidth = 1;
      g.strokeRect(x - 3, y - 24, 46, 47);
    }
    if (a) this.hitBoxes.push({ id: a.id, x: x - 4, y: y - 25, w: 48, h: 56 });
    if (c?.moving) this.walking.push({ a, c });
  }
  characterOpacity(
    a,
    age = Math.max(
      0,
      (Number(a.idle_s) || 0) + this.time - (this.stateAtTime || 0),
    ),
  ) {
    return a.status === "gone"
      ? Math.max(0.15, 0.7 * (1 - age / 20))
      : a.status === "done"
        ? Math.max(0.2, Math.min(1, (120 - age) / 10))
        : 1;
  }
  character(a, x, y, c) {
    const key = characterSpriteKey(a, this.settings, this.sprites),
      im = this.sprites[key];
    if (!im) return;
    const row = c.moving ? (c.dir === "up" ? 1 : c.dir === "down" ? 0 : 2) : 0;
    const f = characterFrame(a, c, this.time);
    const g = this.ctx;
    g.save();
    const age = Math.max(
      0,
      (Number(a.idle_s) || 0) + this.time - (this.stateAtTime || 0),
    );
    g.globalAlpha = this.characterOpacity(a, age);
    if (a.status === "done" && age < 1.5 && !this.paused)
      y -= Math.abs(Math.sin(age * Math.PI * 2)) * 2;
    if (c.moving && c.dir === "left") {
      g.translate(Math.round(x + 16), Math.round(y));
      g.scale(-1, 1);
      g.drawImage(im, f * 16, row * 32, 16, 32, 0, 0, 16, 32);
    } else
      g.drawImage(
        im,
        f * 16,
        row * 32,
        16,
        32,
        Math.round(x),
        Math.round(y),
        16,
        32,
      );
    if (this.cosmetics.includes("crown") && !c.moving) {
      const crownY = y + (this.spriteFrameTops?.[key]?.[row * 7 + f] ?? 2) - 2;
      this.rect(x + 3, crownY + 4, 10, 3, "#dfbb68");
      this.rect(x + 3, crownY + 2, 2, 2, "#dfbb68");
      this.rect(x + 7, crownY + 1, 2, 3, "#dfbb68");
      this.rect(x + 11, crownY + 2, 2, 2, "#dfbb68");
    }
    g.restore();
    this.actorHits?.push({
      id: a.id,
      x: Math.round(x),
      y: Math.round(y),
      w: 16,
      h: 32,
    });
  }
  draw(dt = 0) {
    const cv = this.canvas,
      g = this.ctx,
      W = cv.clientWidth;
    // At Fit, a swipe should reach controls below the mobile floor. Reserve
    // gestures for the canvas only when panning or arranging furniture.
    cv.style.touchAction = this.zoom > 1 || this.edit ? "none" : "pan-y";
    if (!W) return;
    // Geometry depends on width and viewport shape, never the fitted height.
    // Updating only when rows change avoids a resize loop or per-frame styles.
    const room = this.layout(W, this.roomView ? innerWidth / innerHeight : 0),
      aspect = room.w + " / " + room.h;
    if (this.roomAspect !== aspect) {
      this.roomAspect = aspect;
      cv.parentElement?.style.setProperty("--office-room-aspect", aspect);
    }
    const H = cv.clientHeight;
    if (!H) return;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
      cv.width = Math.round(W * dpr);
      cv.height = Math.round(H * dpr);
    }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.imageSmoothingEnabled = false;
    g.clearRect(0, 0, W, H);
    g.fillStyle = "#111720";
    g.fillRect(0, 0, W, H);
    // Furniture warnings can change canvas height. Use the viewport shape so
    // displaying a warning cannot repeatedly flip the desk layout.
    const geometry = room.w + ":" + room.h + ":" + room.columns;
    this.relayout = !!this.geometry && this.geometry !== geometry;
    this.geometry = geometry;
    this.grid = room;
    const decorations = this.settings.decorations
        ? defaultDecor(room, this.cosmetics)
        : [],
      furniture = this.settings.furniture || [],
      desks = room.workstations.map((s) => ({
        // Reserve the full native-resolution label footprint as well as the desk.
        x: s.x - 12,
        y: s.y - 25,
        w: 64,
        h: 72,
      })),
      resolutionKey =
        geometry + JSON.stringify([desks, decorations, furniture]);
    this.furnitureObstacles = desks;
    if (this.furnitureResolutionKey !== resolutionKey) {
      this.furnitureResolutionKey = resolutionKey;
      const result = resolveFurniture(furniture, room, [
        ...desks,
        ...decorations,
      ]);
      this.resolvedFurniture = result.props;
      this.furnitureResolution = {
        relocated: result.relocated,
        unplaced: result.unplaced,
      };
      this.onFurnitureResolution?.(this.furnitureResolution);
    }
    this.navigationProps = [
      ...decorations,
      ...this.resolvedFurniture.map((p) => p.bounds).filter(Boolean),
    ];
    this.navigationKey =
      geometry +
      JSON.stringify([
        room.workstations.map((s) => [s.a?.id || null, s.x, s.y]),
        this.navigationProps,
      ]);
    this.dt = dt;
    this.hitBoxes = [];
    this.actorHits = [];
    this.petHits = [];
    this.propHits = [];
    this.walking = [];
    this.routeBudget = 2;
    const scale =
      Math.min((W - 24) / (room.w + 5), (H - 24) / (room.h + 8)) * this.zoom;
    this.followCamera(room, W, H, scale);
    const ox = (W - room.w * scale) / 2 + this.pan.x,
      oy = (H - room.h * scale) / 2 + this.pan.y;
    this.transform = { scale, ox, oy };
    g.save();
    g.translate(ox, oy);
    g.scale(scale, scale);
    this.room(room);
    // Per-row rugs establish workstation groups without covering footpaths.
    const theme = THEMES.find((t) => t.id === this.settings.theme) || THEMES[0];
    for (let row = 0; row < room.rows; row++) {
      // layout() keeps complete, ordered rows, including vacant workstations.
      const first = room.workstations[row * room.columns],
        last = room.workstations[(row + 1) * room.columns - 1];
      this.rect(
        first.x - 7,
        first.y - 10,
        last.x - first.x + 54,
        40,
        theme.rug,
      );
      this.rect(
        first.x - 5,
        first.y + 28,
        last.x - first.x + 50,
        1,
        theme.accent,
      );
    }
    for (const s of room.workstations) this.desk(s);
    for (const { a, c } of this.walking.sort((a, b) => a.c.y - b.c.y))
      this.character(a, c.x, c.y, c);
    if (this.settings.room_lights === false)
      this.rect(3, 3, room.w - 6, room.h - 6, "#0c19366e");
    this.propReactions = (this.propReactions || []).filter(
      (item) => this.time - item.started < 4,
    );
    if (this.editKind() && this.pointer) {
      const p = this.placement(this.pointer),
        b = p.bounds;
      g.save();
      g.globalAlpha = 0.65;
      this.image(this.editKind(), b.x, b.y, b.w, b.h);
      g.globalAlpha = 1;
      g.strokeStyle = p.valid ? "#a5e0b2" : "#ffb29f";
      g.lineWidth = 1 / scale;
      g.strokeRect(b.x - 1, b.y - 1, b.w + 2, b.h + 2);
      g.restore();
    }
    g.restore();
    // Text uses screen pixels, independent from sprite resolution.
    this.labelBoxes = [];
    if (this.settings.show_labels && scale >= 0.85)
      for (const s of room.seats) {
        const x = ox + (s.x + 20) * scale,
          y = oy + (s.y + 22) * scale,
          width = Math.min(176, 68 * scale - 10),
          max = width - 14,
          // Reserve the next row's approval bubble before adding a detail line.
          details = 26 * scale - 3 >= 32,
          height = details ? 32 : 18;
        g.fillStyle = "#17212f";
        g.beginPath();
        g.roundRect(x - width / 2, y, width, height, 5);
        g.fill();
        g.textAlign = "center";
        g.textBaseline = "alphabetic";
        g.font = '600 13px "Geist", sans-serif';
        let name = String(s.a.label || s.a.id).replace(/[_-]+/g, " ");
        let nameWidth = g.measureText(name).width;
        // Shrink the name before truncating it: step the font down and
        // re-measure at each size, so typical session titles fit whole
        // inside the desk pitch at the current zoom; only genuinely long
        // titles lose their tail.
        for (const size of [11, 10, 9, 8]) {
          if (nameWidth <= max) break;
          g.font = `600 ${size}px "Geist", sans-serif`;
          nameWidth = g.measureText(name).width;
        }
        while (nameWidth > max && name.length > 2) {
          name = name.slice(0, -2) + "…";
          nameWidth = g.measureText(name).width;
        }
        g.fillStyle = "#f4f6f2";
        g.fillText(name, x, y + 13);
        if (details) {
          g.font = '500 12px "Geist", sans-serif';
          g.fillStyle = STATUS_COLORS[s.a.status] || "#a7b2bd";
          let detail =
            s.a.status === "waiting"
              ? "Needs input"
              : s.a.tool
                ? String(s.a.tool).replaceAll("_", " ")
                : STATUS_NAMES[s.a.status] || s.a.status;
          while (g.measureText(detail).width > max && detail.length > 2)
            detail = detail.slice(0, -2) + "…";
          g.fillText(detail, x, y + 26);
        }
        this.labelBoxes.push({
          id: s.a.id,
          x: x - width / 2,
          y,
          w: width,
          h: height,
        });
      }
    if (this.hoverScreen) this.hoverAt(this.hoverScreen);
  }
  agentAt(point, screen) {
    const inside = (h, p) =>
      p && p.x >= h.x && p.x <= h.x + h.w && p.y >= h.y && p.y <= h.y + h.h;
    // Labels are painted last; moving characters are painted over the desks.
    return (
      this.labelBoxes?.findLast((h) => inside(h, screen)) ||
      this.actorHits?.findLast((h) => inside(h, point)) ||
      this.hitBoxes.findLast((h) => inside(h, point))
    );
  }
  hoverAt(screen) {
    this.hoverScreen = !this.edit && !this.drag ? screen : null;
    let text = "";
    if (this.hoverScreen && this.transform) {
      const t = this.transform,
        point = {
          x: (screen.x - t.ox) / t.scale,
          y: (screen.y - t.oy) / t.scale,
        },
        hit = this.agentAt(point, screen),
        agent = hit && this.agents.find((a) => a.id === hit.id),
        prop =
          !hit &&
          this.propHits.findLast(
            (h) =>
              point.x >= h.x &&
              point.x <= h.x + h.w &&
              point.y >= h.y &&
              point.y <= h.y + h.h,
          );
      if (agent)
        text =
          "Inspect " +
          String(agent.label || agent.id).replace(/[_-]+/g, " ") +
          " · " +
          (STATUS_NAMES[agent.status] || agent.status);
      else if (prop) text = PROP_HINTS[prop.kind] || "";
    }
    this.canvas.style.cursor = text ? "pointer" : "default";
    if (this.canvas.title !== text) this.canvas.title = text;
    this.onHover?.(text);
  }
  point(event) {
    const b = this.canvas.getBoundingClientRect(),
      t = this.transform;
    return t
      ? {
          x: (event.clientX - b.left - t.ox) / t.scale,
          y: (event.clientY - b.top - t.oy) / t.scale,
        }
      : null;
  }
  placement(point) {
    const kind = this.editKind();
    if (!kind) return null;
    const occupied = [
      ...(this.furnitureObstacles || this.hitBoxes),
      ...(this.settings.decorations
        ? defaultDecor(this.grid, this.cosmetics)
        : []),
      ...(this.resolvedFurniture || [])
        .filter((p) => p.index !== this.movingIndex && p.bounds)
        .map((p) => p.bounds),
    ];
    const placement = placementAt(kind, point, this.grid, occupied, []);
    placement.valid &&=
      this.movingIndex !== null || this.settings.furniture.length < 24;
    return placement;
  }
  editKind() {
    return this.movingIndex !== null
      ? this.settings.furniture[this.movingIndex]?.kind
      : Object.hasOwn(PROP_SIZES, this.edit)
        ? this.edit
        : null;
  }
  propAt(p) {
    if (!p) return -1;
    return (
      (this.resolvedFurniture || []).findLast((item) => {
        const b = item.bounds;
        return (
          b && p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h
        );
      })?.index ?? -1
    );
  }
  furnitureBounds(index) {
    return this.resolvedFurniture?.[index]?.bounds || null;
  }
  bindInput() {
    const cv = this.canvas;
    let handledTouch = false;
    cv.addEventListener(
      "touchend",
      (e) => {
        if (!handledTouch) return;
        handledTouch = false;
        // A pointerup action can reveal a dialog under the finger. Consume
        // its compatibility click before it activates a new dialog control.
        if (e.cancelable) e.preventDefault();
      },
      { passive: false },
    );
    cv.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || !e.isPrimary) return;
      handledTouch = false;
      this.hoverAt(null);
      const point = this.point(e),
        at = this.edit === "move" ? this.propAt(point) : -1;
      const newlyPicked = at >= 0 && this.movingIndex !== at;
      if (at >= 0) this.onPick?.(at);
      const anchor = at >= 0 ? { ...this.pointer } : null;
      this.drag = {
        id: e.pointerId,
        prop: at >= 0,
        newlyPicked,
        anchor,
        point,
        x: e.clientX,
        y: e.clientY,
        pan: { ...this.pan },
        moved: false,
      };
      cv.setPointerCapture(e.pointerId);
    });
    cv.addEventListener("pointermove", (e) => {
      if (!e.isPrimary || (this.drag && this.drag.id !== e.pointerId)) return;
      this.pointer = this.point(e);
      if (!this.edit && !this.drag && this.pointer) {
        const bounds = cv.getBoundingClientRect();
        this.hoverAt({ x: e.clientX - bounds.left, y: e.clientY - bounds.top });
      }
      if (!this.drag || this.drag.id !== e.pointerId) return;
      const dx = e.clientX - this.drag.x,
        dy = e.clientY - this.drag.y;
      if (Math.hypot(dx, dy) > 5) this.drag.moved = true;
      if (this.drag.prop) {
        this.pointer = {
          x: this.drag.anchor.x + this.pointer.x - this.drag.point.x,
          y: this.drag.anchor.y + this.pointer.y - this.drag.point.y,
        };
      } else if (this.drag.moved && this.zoom > 1) {
        this.setFollowTarget(null);
        this.pan.x = this.drag.pan.x + dx;
        this.pan.y = this.drag.pan.y + dy;
      }
    });
    cv.addEventListener("pointerup", (e) => {
      const drag = this.drag;
      if (!drag || drag.id !== e.pointerId) return;
      this.drag = null;
      if (drag.prop && drag.moved) {
        this.onPlace(this.pointer, this.grid);
        return;
      }
      if (drag.newlyPicked || drag.moved) return;
      const p = this.point(e);
      if (!p) return;
      if (this.edit) {
        handledTouch = e.pointerType === "touch";
        this.onPlace(p, this.grid);
        return;
      }
      const canvasBounds = cv.getBoundingClientRect(),
        screen = {
          x: e.clientX - canvasBounds.left,
          y: e.clientY - canvasBounds.top,
        };
      const hit = this.agentAt(p, screen);
      if (hit) {
        handledTouch = e.pointerType === "touch";
        this.onSelect(hit.id);
        return;
      }
      const h = this.petHits.find(
        (h) => p.x >= h.x && p.x <= h.x + h.w && p.y >= h.y && p.y <= h.y + h.h,
      );
      if (h) {
        handledTouch = e.pointerType === "touch";
        this.petCat(h.key);
        return;
      }
      const prop = this.propHits.findLast(
        (hit) =>
          p.x >= hit.x &&
          p.x <= hit.x + hit.w &&
          p.y >= hit.y &&
          p.y <= hit.y + hit.h,
      );
      if (prop && this.onProp) {
        handledTouch = e.pointerType === "touch";
        this.onProp(prop.kind, prop);
      }
    });
    cv.addEventListener("pointercancel", (e) => {
      if (!e.isPrimary || (this.drag && this.drag.id !== e.pointerId)) return;
      handledTouch = false;
      this.drag = null;
      this.pointer = null;
      this.hoverAt(null);
    });
    cv.addEventListener("lostpointercapture", (e) => {
      if (this.drag?.id === e.pointerId) this.drag = null;
    });
    cv.addEventListener("pointerleave", (e) => {
      if (!e.isPrimary || this.drag) return;
      this.pointer = null;
      this.hoverAt(null);
    });
    cv.addEventListener("keydown", (e) => {
      // Only scene commands may enter the edit/selection state machine.
      // Browser shortcuts and IME confirmation must not mutate furniture.
      if (e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
      if (
        this.edit === "move" &&
        e.key === " " &&
        this.settings.furniture.length
      ) {
        e.preventDefault();
        this.onPick?.(
          ((this.movingIndex ?? -1) + 1) % this.settings.furniture.length,
        );
        return;
      }
      if (this.edit && ["Delete", "Backspace"].includes(e.key)) {
        e.preventDefault();
        this.onRemove?.();
        return;
      }
      if (this.edit && (e.key.startsWith("Arrow") || e.key === "Enter")) {
        e.preventDefault();
        this.pointer ||= { x: this.grid.w / 2, y: this.grid.h - 18 };
        const step = e.shiftKey ? 8 : 4;
        if (e.key === "ArrowLeft") this.pointer.x -= step;
        if (e.key === "ArrowRight") this.pointer.x += step;
        if (e.key === "ArrowUp") this.pointer.y -= step;
        if (e.key === "ArrowDown") this.pointer.y += step;
        this.pointer.x = Math.max(7, Math.min(this.grid.w - 7, this.pointer.x));
        this.pointer.y = Math.max(
          28,
          Math.min(this.grid.h - 10, this.pointer.y),
        );
        if (e.key === "Enter") this.onPlace(this.pointer, this.grid);
        return;
      }
      if (e.key === "Enter") {
        const a = this.list()[0];
        if (a) this.onSelect(a.id);
      }
    });
  }
  setZoom(value) {
    this.zoom = Math.max(1, Math.min(3, value));
    if (this.zoom === 1) {
      this.setFollowTarget(null);
      this.pan = { x: 0, y: 0 };
    }
    this.draw();
  }
  snapshot() {
    this.draw();
    this.canvas.toBlob((blob) => {
      if (blob) downloadBlob(blob, "agent-office.png");
    });
  }
}
