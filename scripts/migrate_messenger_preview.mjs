// Deliberate setup step for the dedicated Neon preview database; never run in a request.
import {readdir,readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import pg from 'pg';
import {neonPoolOptions} from '../preview/lib/neon.mjs';
export async function applyPreviewMigrations(pool,directory=new URL('../preview/migrations/',import.meta.url)){
 const files=(await readdir(directory)).filter(n=>/^\d+_[a-z0-9_]+\.sql$/.test(n)).sort();
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  await client.query("SELECT pg_advisory_xact_lock(690019)");
  await client.query('CREATE TABLE IF NOT EXISTS preview_m_schema_migrations (name TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())');
  const completed=[];
  for(const name of files){const sql=await readFile(new URL(name,directory),'utf8'),checksum=createHash('sha256').update(sql).digest('hex');const prior=await client.query('SELECT checksum FROM preview_m_schema_migrations WHERE name=$1',[name]);if(prior.rows.length){if(prior.rows[0].checksum!==checksum)throw new Error('Applied preview migration checksum changed.');continue}await client.query(sql);await client.query('INSERT INTO preview_m_schema_migrations(name,checksum) VALUES($1,$2)',[name,checksum]);completed.push(name)}
  await client.query('COMMIT');return completed;
 }catch(e){await client.query('ROLLBACK');throw e}finally{client.release()}
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
 const pool=new pg.Pool(neonPoolOptions(process.env.NEWS69_MESSENGER_PREVIEW_NEON_URL));
 try{const applied=await applyPreviewMigrations(pool);console.log('Preview migrations applied:',applied.length)}catch(e){console.error('Preview migration failed:',e.code||e.name);process.exitCode=1}finally{await pool.end()}
}
