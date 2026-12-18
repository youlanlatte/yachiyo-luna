// Run with Electron. Keep the vector master and raster exports in sync.
const {app,BrowserWindow}=require('electron');
const path=require('node:path');
const fs=require('node:fs');
const output=ext=>path.join(__dirname,'../assets/yachiyo.'+ext);
app.whenReady().then(async()=>{
  const window=new BrowserWindow({show:false, webPreferences:{sandbox:true}});
  const source=fs.readFileSync(output('svg')).toString('base64');
  await window.loadURL('about:blank');
  const sizes=[16,20,24,32,40,48,64,128,256,512,1024];
  const images=await window.webContents.executeJavaScript(`(async()=>{
    const img=new Image();
    img.src='data:image/svg+xml;base64,${source}';
    await img.decode();
    return ${JSON.stringify(sizes)}.map(size=>{
      const canvas=document.createElement('canvas');
      canvas.width=canvas.height=size;
      canvas.getContext('2d').drawImage(img,0,0,size,size);
      return canvas.toDataURL().split(',')[1];
    });
  })()`);
  const pngs=images.map(value=>Buffer.from(value,'base64'));
  const icons=pngs.slice(0,-2);
  const header=Buffer.alloc(6+icons.length*16);
  header.writeUInt16LE(1,2);
  header.writeUInt16LE(icons.length,4);
  let offset=header.length;
  icons.forEach((data,i)=>{
    const entry=6+i*16;
    header[entry]=header[entry+1]=sizes[i]%256;
    header.writeUInt16LE(1,entry+4);
    header.writeUInt16LE(32,entry+6);
    header.writeUInt32LE(data.length,entry+8);
    header.writeUInt32LE(offset,entry+12);
    offset+=data.length;
  });
  fs.writeFileSync(output('ico'), Buffer.concat([header,...icons]));
  fs.writeFileSync(output('png'),pngs.at(-2));
  function chunk(type,bytes){
    const prefix=Buffer.alloc(8);
    prefix.write(type);prefix.writeUInt32BE(8+bytes.length,4);
    return Buffer.concat([prefix,bytes]);
  }
  const keys={16:'icp4',32:'icp5',64:'icp6',128:'ic07',256:'ic08',512:'ic09',1024:'ic10'};
  fs.writeFileSync(output('icns'),chunk('icns',Buffer.concat(sizes.flatMap((size,i)=>keys[size]?[chunk(keys[size],pngs[i])]:[]))));
  app.exit(0);
}).catch(error=>{console.error(error);app.exit(1);});
