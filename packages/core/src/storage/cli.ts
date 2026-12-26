import path from "node:path";
import { MigrationRunner } from "./migrations.js";

async function main() {
  const command = process.argv[2] ?? "status";
  const dataDir = path.resolve(process.cwd(), process.env.FTA_DATA_DIR ?? "../../data");
  const runner = new MigrationRunner(dataDir);

  if (command === "up") {
    const res = await runner.up();
    console.log(JSON.stringify({ ok: true, action: "up", dataDir, ...res }, null, 2));
    return;
  }

  if (command === "down") {
    const stepsArg = Number(process.argv[3] ?? "1");
    const steps = Number.isFinite(stepsArg) && stepsArg > 0 ? stepsArg : 1;
    const res = await runner.down(steps);
    console.log(JSON.stringify({ ok: true, action: "down", dataDir, ...res }, null, 2));
    return;
  }

  if (command === "status") {
    const res = await runner.getStatus();
    console.log(JSON.stringify({ ok: true, action: "status", dataDir, ...res }, null, 2));
    return;
  }

  console.error(`Unknown migration command: ${command}. Expected: up | down [steps] | status`);
  process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
