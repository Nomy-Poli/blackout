#!/bin/sh
# usage: assemble.sh  (after `dotnet publish -c Release -o ../out` and `ng build`)
cd "$(dirname "$0")"
rm -rf out site; (cd engine && dotnet publish -c Release -o ../out "$@" 2>&1 | grep -E 'error|-> ') || exit 1
mkdir -p site/blackout/engine; cp -r web/dist/web/browser/* site/blackout/; cp -r out/wwwroot/_framework site/blackout/engine/
find site \( -name '*.br' -o -name '*.gz' \) -delete
node -e '
const fs=require("fs"),p=require("path"),z=require("zlib");let t={};
(function w(d){for(const e of fs.readdirSync(d,{withFileTypes:true})){const f=p.join(d,e.name);if(e.isDirectory())w(f);else{const b=fs.readFileSync(f);const k=f.includes("engine")?"engine":"web";t[k]??={n:0,raw:0,gz:0,br:0};t[k].n++;t[k].raw+=b.length;t[k].gz+=z.gzipSync(b,{level:6}).length;t[k].br+=z.brotliCompressSync(b).length}}})("site");console.log(t)'
