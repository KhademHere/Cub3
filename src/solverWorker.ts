import Cube from 'cubejs';

import {parseSingmasterMoves, type CubeMoveNotation} from './cubeMoves';

export type SolverWorkerRequest =
  | {type: 'prewarm'}
  | {type: 'solve3x3'; jobId: number; facelets: string};

export type SolverWorkerResponse =
  | {type: 'ready'}
  | {type: 'solution'; jobId: number; moves: CubeMoveNotation[]}
  | {type: 'error'; jobId?: number; message: string};

let solverReady = false;

function ensureSolverReady(): void {
  if (solverReady) return;
  Cube.initSolver();
  solverReady = true;
}

const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent<SolverWorkerRequest>) => void) | null;
  postMessage: (msg: SolverWorkerResponse) => void;
};

workerScope.onmessage = (event: MessageEvent<SolverWorkerRequest>) => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === 'prewarm') {
    try {
      ensureSolverReady();
      workerScope.postMessage({type: 'ready'});
    } catch (err) {
      workerScope.postMessage({
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    }
    return;
  }

  if (msg.type === 'solve3x3') {
    try {
      ensureSolverReady();
      const cube = Cube.fromString(msg.facelets);
      if (cube.isSolved()) {
        workerScope.postMessage({type: 'solution', jobId: msg.jobId, moves: []});
        return;
      }
      const rawAlg = cube.solve();
      const moves = parseSingmasterMoves(rawAlg);
      workerScope.postMessage({type: 'solution', jobId: msg.jobId, moves});
    } catch (err) {
      workerScope.postMessage({
        type: 'error',
        jobId: msg.jobId,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }
};
