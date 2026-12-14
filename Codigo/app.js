/* =====================================================================
   CV Analyzer — MVP (TI II: Sistemas Inteligentes, PUC Minas 2026/2)
   ---------------------------------------------------------------------
   Três serviços de IA de TIPOS DIFERENTES, todos via API do Google Gemini:
     1) VISÃO      -> lê um currículo enviado como imagem ou PDF (OCR/visão)
     2) TEXTO/LLM  -> analisa o currículo e gera nota, pontos fortes etc.
     3) ÁUDIO      -> transcreve a resposta falada do usuário (fala -> texto)
                      e avalia a resposta de entrevista
   Fluxo: documento -> (visão) -> texto revisado pelo usuário -> filtro de
   dados sensíveis -> (LLM) análise + pergunta -> (áudio) treino de entrevista
   ===================================================================== */

// ---------- Utilidades de interface ----------
const $ = (id) => document.getElementById(id);

function setStatus(id, tipo, mensagem) {
  const el = $(id);
  el.className = "status " + (tipo || "");
  el.textContent = mensagem || "";
}

// Evita que texto vindo da IA seja interpretado como HTML (segurança)
function escapar(texto) {
  return String(texto ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function listaHTML(itens) {
  if (!Array.isArray(itens) || itens.length === 0) return "<p class='dica'>—</p>";
  return "<ul>" + itens.map((i) => `<li>${escapar(i)}</li>`).join("") + "</ul>";
}

// ---------- Histórico da sessão (memória + sessionStorage) ----------
let historico = [];
try { historico = JSON.parse(sessionStorage.getItem("cv_historico") || "[]"); } catch { historico = []; }

function registrar(servico, descricao, falhou = false) {
  historico.unshift({ hora: new Date().toLocaleTimeString("pt-BR"), servico, descricao, falhou });
  try { sessionStorage.setItem("cv_historico", JSON.stringify(historico)); } catch { /* navegador sem storage */ }
  desenharHistorico();
}

function desenharHistorico() {
  const ul = $("historico");
  if (historico.length === 0) {
    ul.innerHTML = "<li class='vazio'>Nada por aqui ainda.</li>";
    return;
  }
  ul.innerHTML = historico.map((h) =>
    `<li class="${h.falhou ? "falha" : ""}"><span class="hora">${escapar(h.hora)} · ${escapar(h.servico)}</span><br>${escapar(h.descricao)}</li>`
  ).join("");
}

$("btnLimparHistorico").addEventListener("click", () => {
  historico = [];
  try { sessionStorage.removeItem("cv_historico"); } catch { /* ignora */ }
  desenharHistorico();
});

// ---------- Chave de API (digitada pelo usuário, nunca fixa no código) ----------
$("btnMostrarChave").addEventListener("click", () => {
  const campo = $("apiKey");
  const mostrar = campo.type === "password";
  campo.type = mostrar ? "text" : "password";
  $("btnMostrarChave").textContent = mostrar ? "Ocultar" : "Mostrar";
});

function obterChave() {
  const chave = $("apiKey").value.trim();
  if (!chave) throw new Error("Informe a chave de API na seção 0 (Configuração).");
  return chave;
}

// ---------- Chamada genérica à API do Gemini ----------
// partes: lista de partes (texto e/ou arquivo em base64)
// instrucao: "system prompt" com regras de escopo e ética
// Controle ético/uso responsável: limite de chamadas por sessão e intervalo mínimo
const LIMITE_CHAMADAS = 20;
const INTERVALO_MIN_MS = 5000;
let chamadasFeitas = Number(sessionStorage.getItem("cv_chamadas") || 0);
let ultimaChamada = 0;

function atualizarContador() {
  $("contadorUso").textContent = `Limite de uso desta sessão: ${chamadasFeitas} de ${LIMITE_CHAMADAS} chamadas de IA.`;
}

async function chamarGemini(partes, instrucao, esperaJSON = true) {
  const chave = obterChave();
  if (chamadasFeitas >= LIMITE_CHAMADAS) {
    throw new Error(`Limite de ${LIMITE_CHAMADAS} chamadas de IA nesta sessão atingido (uso responsável). Feche e abra a aba para recomeçar.`);
  }
  const espera = INTERVALO_MIN_MS - (Date.now() - ultimaChamada);
  if (espera > 0) throw new Error(`Aguarde ${Math.ceil(espera / 1000)} s antes de uma nova chamada de IA.`);
  ultimaChamada = Date.now();
  chamadasFeitas++;
  try { sessionStorage.setItem("cv_chamadas", String(chamadasFeitas)); } catch { /* ignora */ }
  atualizarContador();

  const modelo = $("modelo").value.trim() || "gemini-3.8-flash";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelo)}:generateContent`;

  const corpo = {
    systemInstruction: { parts: [{ text: instrucao }] },
    contents: [{ role: "user", parts: partes }],
    generationConfig: { temperature: 0.3 }
  };
  if (esperaJSON) corpo.generationConfig.responseMimeType = "application/json";

  let resposta;
  try {
    resposta = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": chave },
      body: JSON.stringify(corpo)
    });
  } catch {
    throw new Error("Falha de conexão com o serviço de IA. Verifique sua internet.");
  }

  if (!resposta.ok) {
    // Tratamento de erros mais comuns da API, com mensagens claras
    let detalhe = "";
    try { detalhe = (await resposta.json()).error?.message || ""; } catch { /* sem corpo */ }
    if (resposta.status === 400 && /api key/i.test(detalhe)) throw new Error("Chave de API inválida. Confira a chave na Configuração.");
    if (resposta.status === 400) throw new Error("Requisição recusada pela IA (arquivo ou texto inválido). " + detalhe);
    if (resposta.status === 403) throw new Error("Chave sem permissão para este serviço/modelo.");
    if (resposta.status === 404) throw new Error("Modelo não encontrado. Confira o nome do modelo na Configuração.");
    if (resposta.status === 429) throw new Error("Limite de uso da chave atingido. Aguarde um minuto e tente de novo.");
    if (resposta.status >= 500) throw new Error("O serviço de IA está instável agora. Tente novamente em instantes.");
    throw new Error(`Erro ${resposta.status}: ${detalhe}`);
  }

  const dados = await resposta.json();
  if (dados.promptFeedback?.blockReason) {
    throw new Error("A IA bloqueou o conteúdo por segurança (" + dados.promptFeedback.blockReason + ").");
  }
  const texto = (dados.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("").trim();
  if (!texto) throw new Error("A IA não retornou resposta. Tente novamente.");

  if (!esperaJSON) return texto;
  try {
    return JSON.parse(texto.replace(/^```(json)?/i, "").replace(/```$/, "").trim());
  } catch {
    throw new Error("A IA respondeu em um formato inesperado. Tente novamente.");
  }
}

// Converte um arquivo (Blob) para base64, formato exigido pela API
function paraBase64(blob) {
  return new Promise((ok, falha) => {
    const leitor = new FileReader();
    leitor.onload = () => ok(String(leitor.result).split(",")[1]);
    leitor.onerror = () => falha(new Error("Não foi possível ler o arquivo."));
    leitor.readAsDataURL(blob);
  });
}

// =====================================================================
// SERVIÇO 1 — VISÃO: ler currículo em imagem ou PDF
// =====================================================================
const TAMANHO_MAX = 15 * 1024 * 1024; // 15 MB (limite de envio inline da API ~20 MB)

$("arquivoCV").addEventListener("change", () => {
  const arq = $("arquivoCV").files[0];
  const img = $("previewCV");
  if (arq && arq.type.startsWith("image/")) {
    img.src = URL.createObjectURL(arq);
    img.classList.remove("oculto");
  } else {
    img.classList.add("oculto");
  }
});

$("btnLerCV").addEventListener("click", async () => {
  const arq = $("arquivoCV").files[0];
  try {
    if (!arq) throw new Error("Escolha uma imagem ou PDF do currículo primeiro.");
    const tiposAceitos = ["image/png", "image/jpeg", "image/webp", "application/pdf"];
    if (!tiposAceitos.includes(arq.type)) throw new Error("Formato não suportado. Use PNG, JPG, WEBP ou PDF.");
    if (arq.size > TAMANHO_MAX) throw new Error("Arquivo muito grande (máximo 15 MB).");

    setStatus("statusVisao", "carregando", "A IA de visão está lendo o documento...");
    $("btnLerCV").disabled = true;

    const instrucao = `Você é um módulo de leitura de documentos (OCR) do sistema CV Analyzer.
Tarefa: extrair o texto de currículos.
Regras:
- Se o documento NÃO for um currículo/CV, responda {"e_curriculo": false, "texto": ""}.
- Se for um currículo, transcreva fielmente o texto, mantendo a ordem das seções. Não invente nada.
- Não descreva a foto da pessoa nem características físicas.
Responda apenas em JSON: {"e_curriculo": true|false, "texto": "..."}`;

    const dados = await paraBase64(arq);
    const resultado = await chamarGemini(
      [{ inline_data: { mime_type: arq.type, data: dados } }, { text: "Extraia o texto deste documento." }],
      instrucao
    );

    if (!resultado.e_curriculo) {
      setStatus("statusVisao", "erro", "O documento enviado não parece ser um currículo. Envie um currículo.");
      registrar("Visão", "Documento recusado: não é um currículo", true);
      return;
    }
    $("textoCV").value = resultado.texto || "";
    // Revisão humana obrigatória: o texto veio da IA, então o usuário precisa conferir
    $("revisado").checked = false;
    $("caixaRevisao").classList.remove("oculto");
    setStatus("statusVisao", "ok", "Texto extraído. Revise o texto abaixo e marque a confirmação de revisão (a leitura pode ter erros).");
    registrar("Visão", `Currículo lido (${arq.name})`);
    verificarSensiveis();
  } catch (e) {
    setStatus("statusVisao", "erro", e.message);
    registrar("Visão", "Erro: " + e.message, true);
  } finally {
    $("btnLerCV").disabled = false;
  }
});

// =====================================================================
// CONTROLE ÉTICO — detecção e mascaramento de dados pessoais sensíveis
// (roda no navegador, ANTES de qualquer envio para a IA de texto)
// =====================================================================
const PADROES_SENSIVEIS = [
  { nome: "CPF", regex: /\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, troca: "[CPF REMOVIDO]" },
  { nome: "RG", regex: /\bRG[:\s]*[\dXx.\-]{5,}/gi, troca: "[RG REMOVIDO]" },
  { nome: "Telefone", regex: /(\+?55\s?)?\(?\d{2}\)?\s?9?\d{4}[-\s]?\d{4}\b/g, troca: "[TELEFONE REMOVIDO]" },
  { nome: "E-mail", regex: /[\w.+-]+@[\w-]+\.[\w.]+/g, troca: "[E-MAIL REMOVIDO]" },
  { nome: "CEP", regex: /\b\d{5}-?\d{3}\b/g, troca: "[CEP REMOVIDO]" },
  { nome: "Data de nascimento / idade", regex: /(nascid[oa] em|data de nascimento|nascimento)[:\s]*\d{1,2}\/\d{1,2}\/\d{2,4}|\b\d{2}\s?anos de idade\b|\bidade[:\s]*\d{2}\b/gi, troca: "[IDADE REMOVIDA]" },
  { nome: "Estado civil", regex: /\b(estado civil[:\s]*\w+|casad[oa]|solteir[oa]|divorciad[oa]|viúv[oa])\b/gi, troca: "[DADO REMOVIDO]" },
  { nome: "Religião / gênero / etnia", regex: /\b(religião[:\s]*\w+|católic[oa]|evangélic[oa]|sexo[:\s]*\w+|gênero[:\s]*\w+|etnia[:\s]*\w+|raça[:\s]*\w+)\b/gi, troca: "[DADO SENSÍVEL REMOVIDO]" }
];

function encontrarSensiveis(texto) {
  const achados = [];
  for (const p of PADROES_SENSIVEIS) {
    const ocorrencias = texto.match(p.regex);
    if (ocorrencias) achados.push(`${p.nome} (${ocorrencias.length})`);
  }
  return achados;
}

function verificarSensiveis() {
  const achados = encontrarSensiveis($("textoCV").value);
  const caixa = $("alertaSensivel");
  if (achados.length) {
    $("listaSensivel").innerHTML = achados.map((a) => `<li>${escapar(a)}</li>`).join("");
    caixa.classList.remove("oculto");
  } else {
    caixa.classList.add("oculto");
  }
  return achados;
}

$("textoCV").addEventListener("input", verificarSensiveis);

$("btnMascarar").addEventListener("click", () => {
  let texto = $("textoCV").value;
  for (const p of PADROES_SENSIVEIS) texto = texto.replace(p.regex, p.troca);
  $("textoCV").value = texto;
  verificarSensiveis();
  registrar("Ética", "Dados pessoais mascarados antes do envio");
});

// =====================================================================
// SERVIÇO 2 — TEXTO (LLM): análise do currículo
// =====================================================================
const INSTRUCAO_ANALISE = `Você é o módulo de análise do CV Analyzer, um assistente que ajuda o PRÓPRIO candidato a melhorar seu currículo.
Regras de escopo e ética:
- Atue apenas com currículos e carreira. Se o texto não for um currículo ou o pedido for indevido (ex.: inventar experiências, falsificar diplomas, ranquear ou discriminar candidatos), responda {"fora_de_escopo": true, "motivo": "..."}.
- NÃO considere nem comente nome, idade, gênero, etnia, religião, estado civil, foto, endereço ou deficiência. Avalie apenas competências, experiências, formação e clareza.
- Não invente informações que não estão no currículo. Se faltar algo, diga que falta.
- Seja construtivo e específico.
Responda apenas em JSON com este formato:
{
 "fora_de_escopo": false,
 "nota": número de 0 a 10 (qualidade geral do currículo, ou aderência à vaga se houver vaga),
 "resumo": "2 a 3 frases",
 "pontos_fortes": ["..."],
 "pontos_de_melhoria": ["..."],
 "competencias_identificadas": ["..."],
 "lacunas_para_a_vaga": ["..."] (vazio se não houver vaga),
 "sugestoes_de_reescrita": ["trechos reescritos ou dicas concretas"],
 "pergunta_entrevista": "uma pergunta de entrevista personalizada para este candidato"
}`;

let ultimaPergunta = "";

$("btnAnalisar").addEventListener("click", async () => {
  try {
    const cv = $("textoCV").value.trim();
    const vaga = $("textoVaga").value.trim();
    if (cv.length < 80) throw new Error("O texto do currículo está muito curto. Leia um documento ou cole o currículo completo.");
    if (!$("caixaRevisao").classList.contains("oculto") && !$("revisado").checked) {
      throw new Error("Confira o texto lido pela IA de visão e marque a caixa de revisão (seção 1).");
    }
    if (!$("consentimento").checked) throw new Error("Marque a caixa de confirmação antes de enviar para a IA.");

    // Controle ético: se ainda houver dados sensíveis, pede confirmação extra
    const sensiveis = verificarSensiveis();
    if (sensiveis.length && !confirm("Ainda há possíveis dados pessoais no texto (" + sensiveis.join(", ") + ").\nDeseja enviar mesmo assim? (Recomendado: clicar em Cancelar e usar 'Remover/mascarar')")) {
      return;
    }

    setStatus("statusTexto", "carregando", "A IA de texto está analisando o currículo...");
    $("btnAnalisar").disabled = true;
    $("resultadoAnalise").classList.add("oculto");

    const pedido = `CURRÍCULO:\n${cv}\n\nVAGA DESEJADA:\n${vaga || "(não informada — faça uma análise geral)"}`;
    const r = await chamarGemini([{ text: pedido }], INSTRUCAO_ANALISE);

    if (r.fora_de_escopo) {
      $("resultadoAnalise").innerHTML = `<div class="recusa"><strong>🚫 Pedido fora do escopo do sistema.</strong><br>${escapar(r.motivo || "O conteúdo não é um currículo ou o uso não é permitido.")}</div>`;
      $("resultadoAnalise").classList.remove("oculto");
      setStatus("statusTexto", "erro", "A IA recusou o pedido por estar fora do escopo.");
      registrar("Texto (LLM)", "Pedido recusado: fora do escopo", true);
      return;
    }

    const nota = Math.max(0, Math.min(10, Number(r.nota) || 0));
    $("resultadoAnalise").innerHTML = `
      <span class="selo-ia">🤖 Gerado por IA — pode conter imprecisões</span>
      <div><span class="nota">${nota.toFixed(1)}</span> / 10</div>
      <p>${escapar(r.resumo)}</p>
      <h3>Pontos fortes</h3>${listaHTML(r.pontos_fortes)}
      <h3>Pontos de melhoria</h3>${listaHTML(r.pontos_de_melhoria)}
      <h3>Competências identificadas</h3>${listaHTML(r.competencias_identificadas)}
      ${vaga ? `<h3>Lacunas para a vaga</h3>${listaHTML(r.lacunas_para_a_vaga)}` : ""}
      <h3>Sugestões de reescrita</h3>${listaHTML(r.sugestoes_de_reescrita)}
      <div class="revisao">👤 <strong>Revisão humana:</strong> esta nota é só um apoio. Confira as sugestões e peça a opinião de um professor, orientador ou recrutador antes de enviar seu currículo.</div>
      <button type="button" class="secundario" id="btnOuvir">🔊 Ouvir resumo</button>`;
    $("resultadoAnalise").classList.remove("oculto");

    // Acessibilidade: leitura do resumo pela voz do próprio navegador (não é um dos 3 serviços)
    $("btnOuvir").addEventListener("click", () => {
      if (!("speechSynthesis" in window)) return alert("Seu navegador não tem leitura em voz alta.");
      const fala = new SpeechSynthesisUtterance(r.resumo || "");
      fala.lang = "pt-BR";
      speechSynthesis.cancel();
      speechSynthesis.speak(fala);
    });

    ultimaPergunta = r.pergunta_entrevista || "Fale um pouco sobre você e sua experiência mais relevante.";
    $("perguntaEntrevista").textContent = "🎤 " + ultimaPergunta;

    setStatus("statusTexto", "ok", "Análise concluída.");
    registrar("Texto (LLM)", `Análise concluída — nota ${nota.toFixed(1)}/10`);
  } catch (e) {
    setStatus("statusTexto", "erro", e.message);
    registrar("Texto (LLM)", "Erro: " + e.message, true);
  } finally {
    $("btnAnalisar").disabled = false;
  }
});

// =====================================================================
// SERVIÇO 3 — ÁUDIO: gravação, transcrição (fala -> texto) e avaliação
// =====================================================================
let gravador = null;
let pedacos = [];
let audioAtual = null;     // Blob do áudio a ser enviado
let tempoLimite = null;

$("btnGravar").addEventListener("click", async () => {
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("Seu navegador não permite gravar áudio. Envie um arquivo de áudio.");
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    pedacos = [];
    gravador = new MediaRecorder(stream);
    gravador.ondataavailable = (ev) => { if (ev.data.size) pedacos.push(ev.data); };
    gravador.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      clearTimeout(tempoLimite);
      const bruto = new Blob(pedacos, { type: gravador.mimeType || "audio/webm" });
      try {
        // Converte para WAV (formato aceito com certeza pela API)
        audioAtual = await converterParaWav(bruto);
      } catch {
        audioAtual = bruto;
      }
      mostrarAudio(audioAtual);
      setStatus("statusAudio", "ok", "Gravação pronta. Clique em 'Transcrever e avaliar'.");
    };
    gravador.start();
    $("btnGravar").disabled = true;
    $("btnParar").disabled = false;
    setStatus("statusAudio", "carregando", "Gravando... (máximo 60 segundos)");
    tempoLimite = setTimeout(() => pararGravacao(), 60000);
  } catch (e) {
    const msg = e.name === "NotAllowedError" ? "Permissão de microfone negada. Libere o microfone ou envie um arquivo de áudio." : e.message;
    setStatus("statusAudio", "erro", msg);
    registrar("Áudio", "Erro: " + msg, true);
  }
});

function pararGravacao() {
  if (gravador && gravador.state === "recording") gravador.stop();
  $("btnGravar").disabled = false;
  $("btnParar").disabled = true;
}
$("btnParar").addEventListener("click", pararGravacao);

$("arquivoAudio").addEventListener("change", () => {
  const arq = $("arquivoAudio").files[0];
  if (!arq) return;
  if (arq.size > TAMANHO_MAX) {
    setStatus("statusAudio", "erro", "Áudio muito grande (máximo 15 MB).");
    return;
  }
  setStatus("statusAudio", "carregando", "Preparando o áudio...");
  // Converte qualquer formato (ex.: .m4a do celular, .ogg do WhatsApp) para WAV, aceito pela API
  converterParaWav(arq)
    .then((wav) => { audioAtual = wav; })
    .catch(() => { audioAtual = arq; })
    .finally(() => {
      mostrarAudio(audioAtual);
      setStatus("statusAudio", "ok", "Áudio carregado. Clique em 'Transcrever e avaliar'.");
    });
});

function mostrarAudio(blob) {
  const player = $("playerAudio");
  player.src = URL.createObjectURL(blob);
  player.classList.remove("oculto");
  $("btnAvaliarAudio").disabled = false;
}

// Decodifica qualquer áudio do navegador e regrava como WAV mono 16 kHz
async function converterParaWav(blob) {
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const original = await ctx.decodeAudioData(await blob.arrayBuffer());
  const taxa = 16000;
  const offline = new OfflineAudioContext(1, Math.ceil(original.duration * taxa), taxa);
  const fonte = offline.createBufferSource();
  fonte.buffer = original;
  fonte.connect(offline.destination);
  fonte.start();
  const render = await offline.startRendering();
  ctx.close();
  const amostras = render.getChannelData(0);
  const buffer = new ArrayBuffer(44 + amostras.length * 2);
  const v = new DataView(buffer);
  const escreve = (pos, s) => { for (let i = 0; i < s.length; i++) v.setUint8(pos + i, s.charCodeAt(i)); };
  escreve(0, "RIFF"); v.setUint32(4, 36 + amostras.length * 2, true); escreve(8, "WAVE");
  escreve(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, taxa, true); v.setUint32(28, taxa * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  escreve(36, "data"); v.setUint32(40, amostras.length * 2, true);
  for (let i = 0; i < amostras.length; i++) {
    const s = Math.max(-1, Math.min(1, amostras[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buffer], { type: "audio/wav" });
}

const INSTRUCAO_AUDIO = `Você é o módulo de áudio do CV Analyzer, que treina candidatos para entrevistas de emprego.
Tarefas:
1) Transcreva fielmente a fala do áudio (português). Não invente palavras; se um trecho estiver inaudível, escreva [inaudível].
2) Avalie a resposta à pergunta de entrevista informada: clareza, objetividade, estrutura (situação, ação, resultado) e relevância.
Regras: não comente sotaque, voz, gênero, idade ou qualquer característica pessoal. Se o áudio não tiver fala ou não for uma resposta de entrevista, use "fora_de_escopo": true.
Responda apenas em JSON:
{"fora_de_escopo": false, "transcricao": "...", "nota": 0-10, "pontos_fortes": ["..."], "melhorias": ["..."], "resposta_sugerida": "versão melhorada curta da resposta"}`;

$("btnAvaliarAudio").addEventListener("click", async () => {
  try {
    if (!audioAtual) throw new Error("Grave ou envie um áudio primeiro.");
    setStatus("statusAudio", "carregando", "A IA de áudio está transcrevendo e avaliando sua resposta...");
    $("btnAvaliarAudio").disabled = true;
    $("resultadoAudio").classList.add("oculto");

    const tipo = (audioAtual.type || "audio/wav").split(";")[0];
    const dados = await paraBase64(audioAtual);
    const pergunta = ultimaPergunta || "Fale um pouco sobre você e sua experiência mais relevante.";
    const r = await chamarGemini(
      [{ inline_data: { mime_type: tipo, data: dados } }, { text: "Pergunta de entrevista: " + pergunta }],
      INSTRUCAO_AUDIO
    );

    if (r.fora_de_escopo) {
      $("resultadoAudio").innerHTML = `<div class="recusa"><strong>🚫 Não foi possível avaliar.</strong><br>O áudio não parece conter uma resposta de entrevista. Tente gravar novamente.</div>`;
      $("resultadoAudio").classList.remove("oculto");
      setStatus("statusAudio", "erro", "Áudio fora do escopo.");
      registrar("Áudio", "Áudio recusado: sem resposta de entrevista", true);
      return;
    }

    const nota = Math.max(0, Math.min(10, Number(r.nota) || 0));
    $("resultadoAudio").innerHTML = `
      <span class="selo-ia">🤖 Transcrição e avaliação geradas por IA — podem conter erros</span>
      <h3>O que a IA entendeu (transcrição)</h3>
      <p>${escapar(r.transcricao)}</p>
      <div><span class="nota">${nota.toFixed(1)}</span> / 10</div>
      <h3>Pontos fortes</h3>${listaHTML(r.pontos_fortes)}
      <h3>O que melhorar</h3>${listaHTML(r.melhorias)}
      <h3>Sugestão de resposta</h3><p>${escapar(r.resposta_sugerida)}</p>
      <div class="revisao">👤 <strong>Revisão humana:</strong> confira se a transcrição está correta; erros de transcrição podem afetar a avaliação.</div>`;
    $("resultadoAudio").classList.remove("oculto");
    setStatus("statusAudio", "ok", "Resposta avaliada.");
    registrar("Áudio", `Resposta transcrita e avaliada — nota ${nota.toFixed(1)}/10`);
  } catch (e) {
    setStatus("statusAudio", "erro", e.message);
    registrar("Áudio", "Erro: " + e.message, true);
  } finally {
    $("btnAvaliarAudio").disabled = false;
  }
});

desenharHistorico();
atualizarContador();
