export function cityLabels(map, collection, toggle) {
  if (!collection) return;
  const layer=document.createElement('div');
  layer.className='city-labels';layer.setAttribute('aria-hidden','true');
  map.getCanvasContainer().append(layer);
  const cities=collection.features.filter(f=>['1','2'].includes(String(f.properties.rank)))
    .sort((a,b)=>Number(a.properties.rank)-Number(b.properties.rank) || a.id.localeCompare(b.id));
  const labels=cities.map(city=>{
    const text=document.createElement('span');text.textContent=city.properties.label;
    text.dataset.rank=city.properties.rank;layer.append(text);return text;
  });
  function draw() {
    const zoom=map.getZoom(), occupied=[];
    layer.hidden=!toggle.checked || zoom<2;
    if (layer.hidden) return;
    const w=layer.clientWidth,h=layer.clientHeight;
    cities.forEach((city,i)=>{
      const node=labels[i],rank=Number(city.properties.rank);
      const {x,y}=map.project(city.geometry.coordinates);
      node.hidden=(rank===2 && zoom<5) || x<0 || x>w || y<0 || y>h;
      if (node.hidden) return;
      const width=node.offsetWidth;
      const positions=[[x+6,y-16],[x-width-6,y-16],[x+6,y+4],[x-width/2,y-30]];
      const pos=positions.find(([l,t])=>l>=0 && l+width<=w && t>=0 && t+17<=h &&
        occupied.every(([a,b,c,d])=>l+width<a || l>c || t+17<b || t>d));
      if (!pos && rank===2) {node.hidden=true;return;}
      const [l,t]=pos || positions[0];
      node.style.transform='translate('+Math.round(l)+'px,'+Math.round(t)+'px)';
      occupied.push([l-2,t-1,l+width+2,t+18]);
    });
  }
  map.on('move',draw);map.on('resize',draw);toggle.onchange=draw;draw();
}
