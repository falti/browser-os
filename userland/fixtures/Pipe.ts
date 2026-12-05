// Test fixture: hands on every value it reads, wrapped in a record, and counts them. Not shipped.
import { lastError, println, readValue, writeValue } from "sys";

function main(): void {
  let count = 0;
  for (let value = readValue(); value != null; value = readValue()) {
    count++;
    if (!writeValue("{\"got\":" + value! + "}")) println("refused: " + lastError().toString());
  }
  if (!writeValue("not json")) println("bad json: " + lastError().toString());
  println("read " + count.toString());
}

main();
