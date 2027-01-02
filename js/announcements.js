// Announcements posted to the school's Telegram channel.
import {functions} from './firebase.js';
import {httpsCallable} from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-functions.js';
import {$,toast,escapeHTML,modal} from './ui.js';
import {getSchoolCollection} from './data.js';

export async function announcementsPage(root,ctx){
  const {schoolId,welcome} = ctx;
  const [{data:setup},history] = await Promise.all([
    httpsCallable(functions,'getTelegramSettings')(),
    getSchoolCollection(schoolId,'announcements',500)
  ]);
  history.sort((a,b)=>String(b.sentAt||'').localeCompare(String(a.sentAt||'')));
  const link = location.origin + location.pathname;
  const templates = {
    'ውጤት ወጥቷል':`📢 የተማሪዎች ውጤት ወጥቷል።\nለማየት፦ ${link}\n"ውጤት ለማየት" የሚለውን ተጭነው የተማሪውን መለያ ቁጥር እና የወላጅ ስልክ ያስገቡ።`,
    'የወላጅ ስብሰባ':'📢 የወላጆች ስብሰባ\nቀን፦ \nሰዓት፦ \nቦታ፦ ',
    'የክፍያ ማስታወሻ':'📢 ውድ ወላጆች፣ የዚህን ወር ክፍያ እስከ ______ እንዲፈጽሙ እናስታውሳለን።'
  };

  root.innerHTML = welcome('Announcements','Post notices to your school\'s Telegram channel.',
    `<div class="actions"><button class="btn secondary" id="tg-setup">⚙ Telegram channel</button></div>`) +
  `<div class="card" style="margin-bottom:16px">
    <p>${setup.connected?`Channel: <b>${escapeHTML(setup.channel)}</b>`:'<b>No channel connected yet.</b> Select “Telegram channel” to connect it.'}</p>
    <div class="toolbar">${Object.keys(templates).map(name=>`<button class="btn secondary small" data-template="${escapeHTML(name)}">${escapeHTML(name)}</button>`).join('')}</div>
    <div class="field"><textarea id="tg-text" rows="6" maxlength="4000" placeholder="መልእክትዎን ይጻፉ…"></textarea></div>
    <div class="hint">⚠️ Everyone in the channel sees this. Do not include a student's name, marks, absence or unpaid fees.</div>
    <button class="btn" id="tg-send" ${setup.connected?'':'disabled'}>📤 Send to channel</button>
  </div>
  <div class="card"><div class="table-wrap"><table><thead><tr><th>Sent</th><th>Message</th><th>By</th></tr></thead><tbody>
    ${history.map(h=>`<tr><td>${escapeHTML(new Date(h.sentAt).toLocaleString())}</td><td style="white-space:pre-wrap">${escapeHTML(h.text||'')}</td><td>${escapeHTML(h.sentBy||'')}</td></tr>`).join('')||'<tr><td colspan="3" class="empty">Nothing sent yet.</td></tr>'}
  </tbody></table></div></div>`;

  const reload = () => announcementsPage(root,ctx).catch(e=>toast(e.message));
  root.querySelectorAll('[data-template]').forEach(b=>b.onclick=()=>{ $('#tg-text').value = templates[b.dataset.template]; });
  $('#tg-send').onclick = async e=>{
    const button = e.currentTarget, text = $('#tg-text').value.trim();
    if(!text) return toast('Write a message first.');
    if(!confirm(`Send this to ${setup.channel}? Everyone in the channel will see it.`)) return;
    button.disabled = true;
    try{
      await httpsCallable(functions,'sendAnnouncement')({text});
      toast('Sent to the channel');
      await reload();
    }catch(err){ button.disabled=false; toast(err.message); }
  };
  $('#tg-setup').onclick = ()=>{
    const m = modal('Telegram channel',`<form id="tg-form">
      <ol class="hint"><li>In Telegram open <b>@BotFather</b>, send /newbot and copy the token.</li><li>In your channel, add that bot as an <b>administrator</b>.</li><li>Enter both below.</li></ol>
      <div class="field"><label>Bot token *</label><input name="botToken" type="password" required autocomplete="off" placeholder="${setup.connected?'Enter the token again to change':''}"></div>
      <div class="field"><label>Channel *</label><input name="channel" required placeholder="@yourschool" value="${escapeHTML(setup.channel)}"></div>
    </form>`);
    m.save.onclick = async ()=>{
      const f = $('#tg-form',m.root);
      if(!f.reportValidity()) return;
      m.save.disabled = true;
      try{
        await httpsCallable(functions,'saveTelegramSettings')({botToken:f.botToken.value, channel:f.channel.value});
        m.close(); toast('Channel connected'); await reload();
      }catch(err){ m.save.disabled=false; toast(err.message); }
    };
  };
}
