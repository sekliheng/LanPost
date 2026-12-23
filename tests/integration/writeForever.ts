// Run by database.test.ts in its own process, which is then killed mid-write.
import { openDatabase } from '../../src/main/db/database.ts';
import { createServices } from '../../src/main/services/index.ts';
import type { Encryptor } from '../../src/main/services/localValues.ts';

const folder = process.argv[2];
if (!folder) throw new Error('Pass a data folder.');
const { workspaces, localActor } = createServices(openDatabase(folder), {} as Encryptor);
process.stdout.write('writing\n');
for (let i = 0; ; i++) {
  const { id } = workspaces.create(`Workspace ${i}`, localActor);
  workspaces.rename(id, `Renamed ${i} ${'x'.repeat(150)}`, localActor);
}
