/* The run/tail/kill core of a suite runner, in one place.
 *
 * `client/tools/run-tests.mjs` and `tools/e2e/run-all.js` both run one child
 * process at a time, keep the tail of its output, kill its whole process group
 * when it runs out of time, and print a table of the rows at the end. Each of
 * them had its own copy of that, so a fix to the kill order or to the tail
 * length had to be made twice, and a fix in one copy left the other one wrong.
 * This file is that core. Both runners keep their own list, their own filter
 * and their own verdict, and call `makeRunner` for the rest.
 *
 * A child leads its own process group (it is spawned detached), so a timeout or
 * a signal to the runner takes down the browser or the server the child
 * started, not only the node process that opened it.
 *
 * Every runner prints the same `summary:` line, so a script that reads the end
 * of a run reads one shape.
 *
 *   const runner = makeRunner({
 *     name: 'run-tests',          // prefix on an error line
 *     cwd: clientDir,             // working directory of every child
 *     limit: 64 * 1024,           // bytes of output kept per child
 *     timeout: TIMEOUT_S * 1000,  // 0 waits forever
 *     cwdOf: () => clientDir,     // optional, per child; overrides cwd
 *     envOf: (item) => process.env,
 *     killWait: 0,                // ms between SIGTERM and SIGKILL on a timeout
 *   });
 *   const r = await runner.run(item);   // { code, signal, timedOut, out, ms }
 *   runner.totalMs();                   // summed `ms` of every finished child
 */
"use strict";

const { spawn } = require("node:child_process");
const { dirname } = require("node:path");

function makeRunner(opts) {
  const o = opts || {};
  const name = o.name || "runner";
  const cwd = o.cwd || process.cwd();
  const cwdOf = o.cwdOf || (() => cwd);
  const envOf = o.envOf || (() => process.env);
  const limit = o.limit === undefined ? 64 * 1024 : o.limit;
  const timeout = o.timeout === undefined ? 0 : o.timeout;
  const killWait = o.killWait === undefined ? 0 : o.killWait;

  // live is the child running now, if any. A signal handler needs it.
  let live = null;
  let total = 0;

  // killGroup signals the child's whole process group and falls back to the
  // child alone when it never made it into a group.
  function killGroup(child, signal) {
    try {
      process.kill(-child.pid, signal);
    } catch (_) {
      try {
        child.kill(signal);
      } catch (_) {
        /* already gone */
      }
    }
  }

  // shutdown is the timeout kill: SIGTERM first when killWait is set, then
  // SIGKILL for a child that stayed up.
  function shutdown(child) {
    if (!killWait) {
      killGroup(child, "SIGKILL");
      return;
    }
    killGroup(child, "SIGTERM");
    setTimeout(() => killGroup(child, "SIGKILL"), killWait).unref();
  }

  function create(item) {
    if (o.create) return o.create(item);
    // An item that already names its program is a spawn spec, so a test can run
    // `node -e <code>` without a wrapper.
    if (item && typeof item === "object") return item;
    return {
      cmd: process.execPath,
      args: [String(item)],
      cwd: cwdOf(item),
      env: envOf(item),
    };
  }

  function run(item) {
    return new Promise((done) => {
      const started = Date.now();
      const spec = create(item);
      const child = spawn(spec.cmd, spec.args, {
        cwd: spec.cwd,
        env: spec.env,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      live = child;
      let out = "";
      let timedOut = false;
      let timer = null;
      const keep = (buf) => {
        out += buf.toString();
        // Bound what a runaway child can make this process hold.
        if (limit && out.length > limit * 2)
          out = out.slice(out.length - limit);
      };
      const finish = (code, signal) => {
        if (timer) clearTimeout(timer);
        if (live === child) live = null;
        const ms = Date.now() - started;
        total += ms;
        done({ code: timedOut ? "timeout" : code, signal, timedOut, out, ms });
      };
      if (timeout > 0) {
        timer = setTimeout(() => {
          timedOut = true;
          shutdown(child);
        }, timeout);
      }
      child.stdout.on("data", keep);
      child.stderr.on("data", keep);
      child.on("error", (err) => {
        out += "\n" + err.message;
        finish(-1, null);
      });
      child.on("close", (code, signal) => finish(code, signal));
    });
  }

  return {
    run,
    totalMs: () => total,
    // stop is what a signal handler calls: the child's group gets the same
    // signal as this process.
    stop: (signal) => {
      if (live) killGroup(live, signal);
    },
    name,
  };
}

// secs is a duration in ms, as the tables print it.
const secs = (ms) => (ms / 1000).toFixed(1) + "s";

// tailOf is the last `n` non-empty lines of a child's output. The useful part
// of a failed run is its end, because these suites print a PASS line per check.
function tailOf(out, n) {
  const lines = String(out || "")
    .split("\n")
    .filter((one) => one.trim().length > 0);
  return lines.slice(-n).join("\n");
}

// summaryLine is the one summary every runner prints.
function summaryLine(o) {
  const total =
    o.total === undefined ? o.passed + o.skipped + o.failed : o.total;
  let line =
    "summary: " +
    o.passed +
    " ok · " +
    (o.skipped || 0) +
    " skipped · " +
    o.failed +
    " failed · " +
    total +
    " run";
  if (o.ms !== undefined) line += " · " + secs(o.ms);
  return line;
}

// pad is a cell of a fixed width, cut or filled with spaces.
const pad = (text, n) => (text + " ".repeat(n)).slice(0, n);

module.exports = { makeRunner, secs, tailOf, summaryLine, pad };
