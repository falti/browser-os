// Test fixture: exercises the sound calls. Not shipped.
import { errorText, lastError, playTune, println, setSample, startTune, stopSound } from "sys";

function main(): void {
  const wave = heap.alloc(4);
  store<i8>(wave, 0);
  store<i8>(wave + 1, 127);
  store<i8>(wave + 2, 0);
  store<i8>(wave + 3, -128);
  println("sample: " + (setSample(2, wave, 4, 8000, true) ? "ok" : errorText(lastError())));
  println("start: " + (startTune("sample2 C4:5000", 1) ? "ok" : errorText(lastError())));
  println("play: " + (playTune("triangle A4:30 -:10 880:30") ? "ok" : errorText(lastError())));
  println("bad: " + (playTune("X9") ? "ok" : errorText(lastError())));
  println("no sample: " + (playTune("sample5 C4") ? "ok" : errorText(lastError())));
  stopSound(1);
  println("done");
}

main();
