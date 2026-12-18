ObjC.import('Foundation');
function run(argv) {
  const out = [];
  for (const f of argv) {
    const src = $.NSString.stringWithContentsOfFileEncodingError(f, $.NSUTF8StringEncoding, null).js;
    try { new Function(src.replace(/^\s*import\b.*$/gm, '').replace(/^(\s*)export (default )?/gm, '$1')); out.push('ok  ' + f); } catch (e) { out.push('ERR ' + f + ': ' + e); }
  }
  return out.join('\n');
}
