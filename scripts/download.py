# Downloads Karachi streets, buildings, rivers or place names from Overture Maps into <type>.parquet in the folder you run it from.
# Run from the raw data folder, once each:  python download.py transportation segment | buildings building | base water | divisions division_area
import sys,time,pyarrow.dataset as ds,pyarrow.compute as pc,pyarrow.fs as pfs,pyarrow.parquet as pq,pyarrow as pa
theme,typ=sys.argv[1:3]; xmin,ymin,xmax,ymax=66.90,24.78,67.30,25.08
fs=pfs.S3FileSystem(anonymous=True,region="us-west-2",retry_strategy=pfs.AwsStandardS3RetryStrategy(max_attempts=10),request_timeout=60,connect_timeout=20)
t=time.time(); d=ds.dataset(f"overturemaps-us-west-2/release/2026-12-16.0/theme={theme}/type={typ}/",filesystem=fs,format="parquet")
f=(pc.field("bbox","xmin")<xmax)&(pc.field("bbox","xmax")>xmin)&(pc.field("bbox","ymin")<ymax)&(pc.field("bbox","ymax")>ymin)
cols=[c for c in ["id","geometry","height","num_floors","subtype","class","names","road_surface","level_rules"] if c in d.schema.names]
from concurrent.futures import ThreadPoolExecutor
def meta(fr):
    for a in range(8):
        try: return fr.split_by_row_group(filter=f)
        except OSError: time.sleep(1)
    raise SystemExit('meta failed')
fr=list(d.get_fragments()); print('files',len(fr),flush=True)
with ThreadPoolExecutor(32) as ex: frs=[g for gs in ex.map(meta,fr) for g in gs]
print("groups",len(frs),time.time()-t,flush=True); 
def rd(q):
    i,g=q
    for a in range(10):
        try: tb=g.to_table(columns=cols,filter=f,use_threads=False,schema=d.schema); print(i,tb.num_rows,round(time.time()-t),flush=True); return tb
        except OSError as e: print("retry",i,a,str(e)[:80],flush=True); time.sleep(2)
    raise SystemExit("failed")
with ThreadPoolExecutor(6) as ex: out=list(ex.map(rd,enumerate(frs)))
tb=pa.concat_tables(out); pq.write_table(tb,typ+".parquet"); print("DONE",tb.num_rows)
