// Adapt the small parameterized message service to Netlify Postgres.
const numeric=new Set(['n','created_at','expires_at','requester_read','recipient_read','last_message','unread']);
function normalize(row){if(!row)return null;return Object.fromEntries(Object.entries(row).map(([k,v])=>[k,numeric.has(k)&&v!==null?Number(v):v]))}
export function postgresAdapter(pool){
 function prepared(source){let values=[];let count=0;let sql=source.replace(/\?/g,()=>'$'+(++count));if(sql.includes('INSERT OR IGNORE'))sql=sql.replace('INSERT OR IGNORE','INSERT')+' ON CONFLICT DO NOTHING';return {bind(...args){values=args;return this},query(client=pool){return client.query(sql,values)},async first(){return normalize((await this.query()).rows[0])},async all(){return {results:(await this.query()).rows.map(normalize)}},async run(){return this.query()}}}
 return {prepare:prepared,async batch(statements){const client=await pool.connect();try{await client.query('BEGIN');const results=[];for(const s of statements)results.push(await s.query(client));await client.query('COMMIT');return results}catch(e){await client.query('ROLLBACK');throw e}finally{client.release()}}};
}
