import sys, time, pyarrow.dataset as ds, pyarrow.compute as pc, pyarrow.fs as pfs, pyarrow.parquet as pq
theme, typ, out, xmin, ymin, xmax, ymax = sys.argv[1], sys.argv[2], sys.argv[3], *map(float, sys.argv[4:8])
fs = pfs.S3FileSystem(anonymous=True, region="us-west-2")
path = f"overturemaps-us-west-2/release/2026-12-16.0/theme={theme}/type={typ}/"
t=time.time()
d = ds.dataset(path, filesystem=fs, format="parquet")
print("files", len(d.files), time.time()-t, flush=True)
f = (pc.field("bbox","xmin") < xmax) & (pc.field("bbox","xmax") > xmin) & (pc.field("bbox","ymin") < ymax) & (pc.field("bbox","ymax") > ymin)
cols = [c for c in ["id","geometry","height","num_floors","subtype","class","names"] if c in d.schema.names]
tb = d.to_table(columns=cols, filter=f)
print("rows", tb.num_rows, time.time()-t)
pq.write_table(tb, out)
