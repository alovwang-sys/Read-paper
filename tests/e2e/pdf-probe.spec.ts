import { expect, test } from '@playwright/test';
import { composer, installControlledServices, openSeedPaper, selectionMenu } from '../../docs/verification/continuous-workspace/harness';
test.use({ storageState: { cookies: [], origins: [] } });
for (const offset of [0, 1, 2, 3, 5]) test('Drag first step ' + offset, async ({page}) => {
  await installControlledServices(page);
  await page.goto('/');
  await openSeedPaper(page);
  await composer(page).fill('未发送的示例草稿');
  const span = page.locator('.pdf-text-layer span').filter({hasText:'This self-authored fixture describes'}).first();
  await span.scrollIntoViewIfNeeded();
  const p = await span.evaluate(el=>{
    const r=document.createRange(); r.setStart(el.firstChild!,0); r.setEnd(el.firstChild!,Math.min(58,el.firstChild!.textContent!.length));
    const b=r.getBoundingClientRect();
    const events:string[]=[];
    Object.assign(window,{events});
    for(const name of ['pointerdown','pointerup','pointercancel','dragstart','dragend','selectionchange','mouseup','mousemove','blur']){
      window.addEventListener(name,e=>{
        const t=e.target as HTMLElement;
        events.push([name,t.tagName,t.className,(e as MouseEvent).clientX,getSelection()?.toString().length].join('/'));
      },true);
    }
    return {x:b.left+1,y:b.y+b.height/2,endX:b.right-1};
  });
  await page.mouse.move(p.x,p.y); await page.mouse.down();
  if(offset) await page.mouse.move(p.x+offset,p.y,{steps:offset});
  await page.mouse.move(p.endX,p.y,{steps:15}); await page.mouse.up();
  try {await expect(selectionMenu(page)).toBeVisible({timeout:1500});}
  finally {console.log(offset,await page.evaluate(()=>Reflect.get(window,'events').join(' ')));}
});
