import { parentPort, workerData } from 'node:worker_threads';
import { readImport, type Imported } from '../../shared/transfer/readImport.ts';
import { ImportError } from '../../shared/transfer/report.ts';

export type WorkerAnswer = { ok: true; imported: Imported } | { ok: false; message: string };

function answer(): WorkerAnswer {
  try {
    return { ok: true, imported: readImport(String(workerData)) };
  } catch (error) {
    const isExpected = error instanceof ImportError;
    return {
      ok: false,
      message: isExpected
        ? error.message
        : 'This file could not be read. It may be damaged or nested too deeply.',
    };
  }
}

parentPort?.postMessage(answer());
