import { gameWorker } from "@warrick/kit/worker/router";

export { GameRoom } from "./room";

// The zone route only sends warrick.games/bump-start* here; vite.config.ts uses the same base path.
export default gameWorker("bump-start");
