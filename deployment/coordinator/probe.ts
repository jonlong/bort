import { BortClient } from "../../src/core/client.js";

// Run in a bounded subprocess: attach using the ordinary client, submit nothing,
// and never start a daemon. The deployment controller owns the retry deadline.
const socket = process.argv[2];
if (!socket || process.argv.length !== 3) throw new Error("Expected a coordinator socket path");
BortClient.connect(socket).then(client => {
  client.close();
  process.exit(0);
}, error => {
  console.error(String(error));
  process.exit(1);
});
