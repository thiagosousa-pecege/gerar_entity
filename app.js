// ===== helpers =====
const $ = (s) => document.querySelector(s);

const trim = (s) => String(s ?? "").trim();

function pascal(s){
  return String(s||"")
    .replace(/^GA_/i, "")
    .toLowerCase()
    .split(/[_\s]+/)
    .filter(Boolean)
    .map(w => w[0].toUpperCase() + w.slice(1))
    .join("");
}

function parseBool(v){
  const s = String(v||"").trim().toLowerCase();
  return s==="1" || s==="yes" || s==="true" || s==="no" && false || s==="0" && false ? (s==="1"||s==="yes"||s==="true") : (s==="no" ? false : (s==="false" ? false : !!v));
}

function normalizeManualMap(text){
  // linhas: COL - Prop
  const map = new Map();
  text.split(/\r?\n/).map(l=>l.trim()).filter(Boolean).forEach(line=>{
    const ix = line.indexOf("-");
    if(ix>0){
      const left = line.slice(0, ix).trim().toUpperCase();
      const right = line.slice(ix+1).trim();
      if(left && right) map.set(left, right);
    }
  });
  return map;
}

// ===== type inference =====
function inferCsType(row){
  const dtf = (row.DataTypeFormatted||"").toLowerCase();
  const base = (row.DataType||"").toLowerCase();
  const nullable = row.IsNullable;

  const withNull = (t) => nullable ? (t.endsWith("?") ? t : t+"?") : t;

  // priority: formatted if present
  if(/^uniqueidentifier$/.test(dtf) || base==="uniqueidentifier") return withNull("Guid");
  if(/^datetime2?$/.test(dtf) || base==="datetime" || base==="datetime2") return withNull("DateTime");
  if(/^bit$/.test(dtf) || base==="bit") return withNull("bool");
  if(/^bigint$/.test(dtf) || base==="bigint") return withNull("long");
  if(/^int$/.test(dtf) || base==="int") return withNull("int");
  if(/^float$/.test(dtf) || base==="float") return withNull("double");
  if(/^varchar/.test(dtf) || /^nvarchar/.test(dtf) || base==="varchar" || base==="nvarchar") return "string";

  // numeric(p,s)
  const m = dtf.match(/^numeric\((\d+),\s*(\d+)\)$/i);
  if(m){
    const p = parseInt(m[1],10);
    const s = parseInt(m[2],10);
    if(s > 0) return withNull("decimal");
    // inteiro: decide entre int/long
    if(p > 9) return withNull("long");
    return withNull("int");
  }

  // fallback: string
  return "string";
}

// ===== parse table =====
function parseTable(text){
  const lines = text.split(/\r?\n/).map(l=>l.trim()).filter(Boolean);
  if(lines.length < 2) return [];

  // header
  let headerIdx = 0;
  for(let i=0;i<lines.length;i++){
    if(/^ColumnName\s*\|/i.test(lines[i])){ headerIdx = i; break; }
  }
  const header = lines[headerIdx].split("|").map(s=>s.trim());
  const idx = (name) => header.findIndex(h => h.toLowerCase() === name.toLowerCase());

  const iCol  = idx("ColumnName");
  const iDT   = idx("DataType");
  const iDTF  = idx("DataTypeFormatted");
  const iMax  = idx("MaxLength");
  const iPrec = idx("NumericPrecision");
  const iSca  = idx("NumericScale");
  const iNull = idx("IsNullable");
  const iPK   = idx("IsPrimaryKey");
  const iFK   = idx("IsForeignKey");
  const iRT   = idx("ReferencesTable");
  const iRC   = idx("ReferencesColumn");

  const rows = [];

  for(let i=headerIdx+1; i<lines.length; i++){
    const parts = lines[i].split("|").map(s=>s.trim());
    if(parts.length < header.length) continue;
    const col = parts[iCol];
    if(!col || /-+\+?-+/.test(col)) continue; // separador

    rows.push({
      ColumnName: col,
      DataType: parts[iDT] || "",
      DataTypeFormatted: parts[iDTF] || "",
      MaxLength: parts[iMax] ? Number(parts[iMax]) : null,
      NumericPrecision: parts[iPrec] ? Number(parts[iPrec]) : null,
      NumericScale: parts[iSca] ? Number(parts[iSca]) : null,
      IsNullable: parseBool(parts[iNull]),
      IsPrimaryKey: parseBool(parts[iPK]),
      IsForeignKey: parseBool(parts[iFK]),
      ReferencesTable: parts[iRT] || "",
      ReferencesColumn: parts[iRC] || ""
    });
  }
  return rows;
}

// ===== main generate =====
function generate(){
  const ns = trim($("#ns").value) || "database.Models";
  const manual = normalizeManualMap($("#manualMap").value || "");
  const tableRows = parseTable($("#tableText").value || "");

  if(!tableRows.length){
    $("#output").textContent = "// Tabela não reconhecida.";
    return;
  }

  // class name
  let className = trim($("#className").value);
  if(!className){
    const tn = trim($("#tableName").value);
    className = tn ? pascal(tn) : "Entity";
  }

  // montar propriedades
  const scalars = [];
  const navs = [];

  // PK primeiro (se houver)
  const pk = tableRows.find(r => r.IsPrimaryKey);
  if(pk){
    const propName = manual.get(pk.ColumnName.toUpperCase()) || (pk.ColumnName.toUpperCase()==="ID" ? "Id" : pascal(pk.ColumnName));
    const type = inferCsType(pk).replace(/\?$/,""); // PK não nullable
    scalars.push({ type, name: propName });
  }

  // Demais colunas
  tableRows.forEach(r=>{
    if(pk && r.ColumnName === pk.ColumnName) return;

    // nome da prop
    const suggested = (r.ColumnName.toUpperCase()==="ID" ? "Id" : pascal(r.ColumnName));
    const name = manual.get(r.ColumnName.toUpperCase()) || suggested;

    // tipo
    const type = inferCsType(r);

    // evitar duplicar se já existe (pode acontecer com manual map)
    if(!scalars.some(p => p.name.toLowerCase() === name.toLowerCase())){
      scalars.push({ type, name });
    }

    // FK → navegação
    if(r.IsForeignKey && r.ReferencesTable){
      const navType = pascal(r.ReferencesTable);
      const navName = navType; // Ex.: Company
      if(!navs.some(n => n.name.toLowerCase() === navName.toLowerCase())){
        navs.push({ type: navType, name: navName });
      }
    }
  });

  // gerar código
  const lines = [];
  lines.push("using System;");
  lines.push("using System.Collections.Generic;");
  lines.push("");
  lines.push(`namespace ${ns}`);
  lines.push("{");
  lines.push(`    public class ${className}`);
  lines.push("    {");

  // escalares
  scalars.forEach(p=>{
    lines.push(`        public ${p.type} ${p.name} { get; set; }`);
    lines.push("");
  });

  // navegações (HasOne)
  if(navs.length){
    lines.push("        // Navegações (FKs)");
    navs.forEach(n=>{
      lines.push(`        public ${n.type} ${n.name} { get; set; }`);
    });
    lines.push("");
  }

  // coleções: não dá para inferir de uma única tabela — deixo comentado para adicionar manualmente se desejar
  lines.push("        // Coleções (adicione manualmente se necessário)");
  lines.push("        // public ICollection<OutraEntidade> OutrasEntidades { get; set; }");
  lines.push("");

  // construtor: inicialização de coleções — só se houver coleções (aqui não inferimos)
  // lines.push(`        public ${className}(){`);
  // lines.push("            OutrasEntidades = new List<OutraEntidade>();");
  // lines.push("        }");
  // lines.push("");

  lines.push("    }");
  lines.push("}");

  $("#output").textContent = lines.join("\n");
}

// ===== clipboard & UI =====
async function pasteInto(el){
  try{
    el.value = await navigator.clipboard.readText();
  }catch{
    alert("Permita acesso à área de transferência no navegador.");
  }
}

function copyOut(){
  const t = $("#output").textContent;
  if(!t.trim()){ alert("Nada para copiar."); return; }
  navigator.clipboard.writeText(t);
}

function clearAll(){
  $("#ns").value = "database.Models";
  $("#className").value = "";
  $("#tableName").value = "";
  $("#tableText").value = "";
  $("#manualMap").value = "";
  $("#output").textContent = "// Cole a tabela e clique em \"Gerar Model\"";
}

// wire up
$("#generate").addEventListener("click", generate);
$("#copyOut").addEventListener("click", copyOut);
$("#clearAll").addEventListener("click", clearAll);

$("#pasteTable").addEventListener("click", ()=>pasteInto($("#tableText")));
$("#clearTable").addEventListener("click", ()=>$("#tableText").value="");

$("#pasteManual").addEventListener("click", ()=>pasteInto($("#manualMap")));
$("#clearManual").addEventListener("click", ()=>$("#manualMap").value="");
