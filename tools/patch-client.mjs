/**
 * Apply the per-provider balance patch to a copy of the built-in account
 * settings client bundle.
 *
 * Usage (sync a fresh copy after a DSH upgrade, then patch it):
 *   node tools/patch-client.mjs "<package dir>/lib/client.js"
 *
 * The script is idempotent in the sense that it refuses to run twice: every
 * anchor must appear exactly once, otherwise it aborts without writing.
 */
import fs from 'node:fs'
import vm from 'node:vm'

const file = process.argv[2]
if (file === undefined) {
  console.error('usage: node tools/patch-client.mjs <path to lib/client.js>')
  process.exit(1)
}

const original = fs.readFileSync(file, 'utf8')

function parseError(src) {
  try {
    new vm.Script(src, { filename: 'bundle.js' })
    return null
  } catch (error) {
    return error.message
  }
}

const injectOld = 'const inject=[`slots`,`locale`,`remote`,`remote.account`,`remote.session`,`theme`,`configForms`,`remoteAccess`];'
const injectNew = 'const inject=[`slots`,`locale`,`remote`,`remote.account`,`remote.credentials`,`remote.session`,`remote.llm`,`theme`,`configForms`,`remoteAccess`];'

const operationsOld = 'const operations={avatarFailed:value=>{avatar.failed(value)},'
const providersFace = [
  'providers:async()=>{',
  'const[registered,declared]=await Promise.all([ctx.remote.llm.listProviders(),ctx.remote.llm.listConfigurableProviders()]);',
  'if(!registered.ok&&!declared.ok)throw new Error(`provider directory unavailable`);',
  'const deriveKey=id=>String(id).toUpperCase().replace(/[^A-Z0-9]+/g,`_`)+`_API_KEY`;',
  'const active=new Set(registered.ok?registered.value.map(item=>item.id):[]);',
  'const rows=[];const seen=new Set();',
  'if(declared.ok){for(const entry of declared.value){if(seen.has(entry.provider))continue;rows.push({id:entry.provider,name:entry.displayName,kind:entry.provider===`deepseek-account`?`account`:`other`,active:active.has(entry.provider),profiled:(entry.settingsPath??[]).length>0,refs:[deriveKey(entry.provider),...(entry.provider===`deepseek-official`?[`DEEPSEEK_API_KEY`]:[]),...(entry.nativeAuth===void 0?[]:entry.nativeAuth.env??[])]});seen.add(entry.provider)}}',
  'if(registered.ok){for(const item of registered.value){if(seen.has(item.id))continue;rows.push({id:item.id,name:item.name,kind:item.id===`deepseek-account`?`account`:`other`,active:true,profiled:false,refs:[deriveKey(item.id)]});seen.add(item.id)}}',
  'const rank=row=>row.kind===`account`?0:1;',
  'const sorted=rows.map((row,index)=>({row,index})).sort((left,right)=>rank(left.row)-rank(right.row)||left.index-right.index).map(item=>item.row);',
  'const refs=[...new Set(sorted.filter(row=>row.kind!==`account`&&!row.profiled).flatMap(row=>row.refs))];',
  'let credentials;',
  'if(refs.length>0){try{const result=await ctx.remote.credentials.describe(refs);if(result.ok)credentials=result.value}catch{}}',
  'const configured=row=>credentials!==void 0&&row.refs.some(ref=>credentials[ref]!==void 0&&credentials[ref].configured===true);',
  'return sorted.filter(row=>row.kind===`account`||(row.active&&(row.profiled||configured(row))))',
  '},',
].join('')
const operationsNew = operationsOld + providersFace

const signatureOld = 'function AccountSection({t,useAccount,useTheme,start,cancel,openPlatformPage,avatarFailed}){'
const signatureNew = 'function AccountSection({t,useAccount,useTheme,start,cancel,openPlatformPage,avatarFailed,providers}){'

const statusAnchor = 'const status=failed||streamFailed||attempt?.phase===`failed`?t(`failed`):attempt?.phase===`expired`?t(`expired`):active?t(attempt.phase===`initializing`?`initializing`:attempt.phase===`waiting-browser`?`waiting`:`completing`):signedIn?profile?.contact??t(details?.profile===void 0?`loading`:`profileUnavailable`):t(`signInDescription`);if(!signedIn&&!active)return'

const helpers = [
  'const[providerRows,setProviderRows]=(0,react.useState)(void 0);',
  '(0,react.useEffect)(()=>{',
  'if(typeof providers!==`function`){setProviderRows([]);return}',
  'let stale=!1;',
  'Promise.resolve().then(()=>providers()).then(rows=>{if(!stale)setProviderRows(Array.isArray(rows)?rows:[])}).catch(()=>{if(!stale)setProviderRows([])});',
  'return()=>{stale=!0}',
  '},[providers]);',
  'const consoleUrlOf=id=>{',
  'const key=String(id===void 0?``:id).toLowerCase();',
  'if(key.startsWith(`deepseek`))return `https://platform.deepseek.com/top_up`;',
  'if(key.startsWith(`openai`))return `https://platform.openai.com/settings/organization/billing/overview`;',
  'if(key.startsWith(`anthropic`)||key.startsWith(`claude`))return `https://console.anthropic.com/settings/billing`;',
  'if(key.startsWith(`google`)||key.startsWith(`gemini`)||key.startsWith(`vertex`))return `https://console.cloud.google.com/billing`;',
  'if(key.startsWith(`openrouter`))return `https://openrouter.ai/settings/credits`;',
  'if(key.startsWith(`siliconflow`))return `https://cloud.siliconflow.cn/account/charge`;',
  'if(key.startsWith(`moonshot`)||key.startsWith(`kimi`))return `https://platform.moonshot.cn/console/info`;',
  'if(key.startsWith(`zhipu`)||key.startsWith(`glm`)||key.startsWith(`bigmodel`))return `https://bigmodel.cn/console/overview`;',
  'if(key.startsWith(`dashscope`)||key.startsWith(`qwen`))return `https://dashscope.console.aliyun.com/overview`;',
  'if(key.startsWith(`groq`))return `https://console.groq.com/settings/billing`;',
  'if(key.startsWith(`mistral`))return `https://console.mistral.ai/billing/`;',
  'if(key.startsWith(`xai`))return `https://console.x.ai/`;',
  'if(key.startsWith(`together`))return `https://api.together.xyz/settings/billing`;',
  'if(key.startsWith(`fireworks`))return `https://fireworks.ai/account/billing`;',
  'if(key.startsWith(`deepinfra`))return `https://deepinfra.com/dash/billing`;',
  'if(key.startsWith(`cohere`))return `https://dashboard.cohere.com/billing`;',
  'return void 0',
  '};',
  'const walletAmountNodes=()=>wallets.map(wallet=>(0,react_jsx_runtime.jsx)(`span`,{children:formatBalance(wallet.balance,wallet.currency===`CNY`?`¥`:`$`)},wallet.currency));',
  'const accountBalanceNode=()=>signedIn&&wallets!==void 0&&wallets.length>0',
  '?(0,react_jsx_runtime.jsx)(`span`,{className:AccountSection_module_css_default.amount,children:walletAmountNodes()})',
  ':(!signedIn||details?.balance===void 0)',
  '?(0,react_jsx_runtime.jsx)(`span`,{className:AccountSection_module_css_default.unavailable,children:t(!signedIn?`balanceSignedOut`:`loading`)})',
  ':platformLink(t(`balanceUnavailable`),AccountSection_module_css_default.unavailableLink);',
  'const providerValueNode=row=>{',
  'if(row.kind===`account`)return accountBalanceNode();',
  'const url=consoleUrlOf(row.id);',
  'return (0,react_jsx_runtime.jsxs)(`span`,{className:AccountSection_module_css_default.unavailable,children:[`—`,url===void 0?null:(0,react_jsx_runtime.jsx)(`a`,{className:AccountSection_module_css_default.unavailableLink,href:url,target:`_blank`,rel:`noreferrer`,children:` 控制台`})]});',
  '};',
  'const balanceRowNodes=()=>{',
  'if(providerRows===void 0)return[(0,react_jsx_runtime.jsxs)(`div`,{className:AccountSection_module_css_default.row,children:[(0,react_jsx_runtime.jsx)(`span`,{children:t(`balance`)}),(0,react_jsx_runtime.jsx)(`span`,{className:AccountSection_module_css_default.unavailable,children:t(`loading`)})]},`pending`)];',
  'const rows=providerRows.length>0?providerRows:[{id:`deepseek-account`,name:t(`signedIn`),kind:`account`}];',
  'return rows.map(row=>(0,react_jsx_runtime.jsxs)(`div`,{className:AccountSection_module_css_default.row,children:[(0,react_jsx_runtime.jsx)(`span`,{children:row.name}),providerValueNode(row)]},row.id));',
  '};',
].join('')
const statusNew = statusAnchor.split(';if(!signedIn&&!active)return').join(';' + helpers + 'if(!signedIn&&!active)return')

const rowOld = '(0,react_jsx_runtime.jsxs)(`div`,{className:AccountSection_module_css_default.row,children:[(0,react_jsx_runtime.jsx)(`span`,{children:t(`balance`)}),signedIn&&wallets!==void 0&&wallets.length>0?(0,react_jsx_runtime.jsx)(`span`,{className:AccountSection_module_css_default.amount,children:wallets.map(wallet=>(0,react_jsx_runtime.jsx)(`span`,{children:formatBalance(wallet.balance,wallet.currency===`CNY`?`¥`:`$`)},wallet.currency))}):!signedIn||details?.balance===void 0?(0,react_jsx_runtime.jsx)(`span`,{className:AccountSection_module_css_default.unavailable,children:t(!signedIn?`balanceSignedOut`:`loading`)}):platformLink(t(`balanceUnavailable`),AccountSection_module_css_default.unavailableLink)]})'
const rowNew = '...balanceRowNodes()'

const edits = [
  ['inject', injectOld, injectNew],
  ['operations', operationsOld, operationsNew],
  ['signature', signatureOld, signatureNew],
  ['status', statusAnchor, statusNew],
  ['balance-row', rowOld, rowNew],
]

let output = original
for (const [name, oldText, newText] of edits) {
  const count = output.split(oldText).length - 1
  if (count !== 1) {
    console.error(`ABORT: ${name} anchor matched ${count} times (already patched, or a different DSH build)`)
    process.exit(1)
  }
  output = output.split(oldText).join(newText)
  const error = parseError(output)
  if (error !== null) {
    console.error(`ABORT: syntax break after ${name}: ${error}`)
    process.exit(1)
  }
  console.log(`patched ${name}`)
}

output = output.split('//# sourceMappingURL=client.js.map').join('')
if (!fs.existsSync(file + '.orig')) fs.writeFileSync(file + '.orig', original, 'utf8')
fs.writeFileSync(file, output, 'utf8')
console.log(`wrote ${file} (${original.length} -> ${output.length} chars)`)
