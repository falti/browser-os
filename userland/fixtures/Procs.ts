// Test fixture: lists the process table. Not shipped.
import { lastError, println, processes } from "sys";

function main(): void {
  const list = processes();
  if (list == null) {
    println("no table: " + lastError().toString());
    return;
  }
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    println(p.pid.toString() + "|" + p.shell.toString() + "|" + p.state + "|" + p.seconds.toString() + "|" + (p.self ? "self" : "other") + "|" + p.kind + "|" + p.command);
  }
  println("done");
}

main();
