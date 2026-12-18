import * as db from '../../server/db.mjs';
const o = await db.one("SELECT id FROM orders WHERE public_id=$1", ['uf_uirxy']);
const r = await db.q("SELECT domain, status, note, check_url FROM submissions WHERE order_id=$1 AND domain = ANY($2)", [o.id, ['provenexpert.com','aiagentslist.com','viesearch.com','brownbook.net','marketinginternetdirectory.com','fyple.com']]);
r.forEach(x => console.log(x.domain.padEnd(32), x.status.padEnd(18), (x.note||'').slice(0,70)));
process.exit(0);
