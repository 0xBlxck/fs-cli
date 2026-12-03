// Notes de la version publiée sur GitHub, tirées de src/whatsnew.js. Échoue si la version n'y est pas (rien de publié sans nouveautés).
// Usage : node scripts/release-notes.mjs 3.64.3
import { WHATS_NEW } from '../src/whatsnew.js';

const version = String(process.argv[2] || '').replace(/^v/, '');
const entry = WHATS_NEW.find(e => e.version === version);
if (!entry?.items?.length) {
  console.error(`Aucune nouveauté pour la version ${version} dans src/whatsnew.js`);
  process.exit(1);
}
process.stdout.write([
  ...entry.items.map(i => `- ${i}`),
  '',
  'Installation ou réparation sous Windows : télécharge `installer-fs-cli.cmd` ci-dessous et double-clique dessus.',
  'Mise à jour : automatique avec l\'app Claude sous Windows ; sinon `fs-cli update`.',
  '',
].join('\n'));
