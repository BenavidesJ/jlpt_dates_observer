const HOME = "https://info.jees-jlpt.jp/";
const HORAS = [8, 11, 16, 18]; // hora de Japón, dentro de la ventana
const HORA_NOCHE = 23; // resumen diario fuera de la ventana
const MESES_ANTES = 5;

// Primer domingo de julio (mes 6) o diciembre (mes 11)
const domingo = (y, mes) =>
  Date.UTC(y, mes, 1 + ((7 - new Date(Date.UTC(y, mes, 1)).getUTCDay()) % 7));

// Convocatoria que toca vigilar. Pasa a la siguiente 60 días antes del examen
export function convocatoria(ahora, forzar) {
  const jst = new Date(ahora + 9 * 3600e3),
    y = jst.getUTCFullYear();
  let lista = [
    [y, 1, 6],
    [y, 2, 11],
    [y + 1, 1, 6],
  ];
  if (forzar) {
    const [a, r] = forzar.split("-").map(Number);
    lista = [[a, r, r === 1 ? 6 : 11]];
  }
  const [year, round, mes] =
    lista.find(([a, , m]) => domingo(a, m) - 60 * 864e5 > jst.getTime()) ||
    lista[0];
  const inicio = new Date(domingo(year, mes));
  inicio.setUTCMonth(inicio.getUTCMonth() - MESES_ANTES);
  return { id: `${year}-${round}`, year, round, enVentana: jst >= inicio };
}

// Títulos de la sección de noticias, para detectar las nuevas
export function titulos(html) {
  const zona =
    html.split(/<h2>\s*News\s*<\/h2>/i)[1]?.split(/<\/section>/i)[0] || html;
  return [...zona.matchAll(/<dt\b[^>]*>([\s\S]*?)<\/dt>/gi)]
    .map((m) =>
      m[1]
        .replace(/<(rt|rp)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
        .replace(/<[^>]+>/g, "")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter((t) => /^\d{4}\.\d\d\.\d\d/.test(t));
}

// Quita furigana, etiquetas y espacios; convierte números de ancho completo
export function limpiar(html) {
  return html
    .replace(/<(rt|rp|script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<[^>]+>|&nbsp;/g, "")
    .normalize("NFKC")
    .replace(/[({][ぁ-ゖー]+[)}]/g, "")
    .replace(/\([月火水木金土日](・祝)?\)/g, "")
    .replace(/\s+/g, "");
}

// Lee cada noticia (<dt> título, <dd> texto) y detecta apertura o cierre
export function noticias(html, year, round) {
  const ord = `${round}(?:st|nd)`;
  const tema = new RegExp(`${year}年第${round}回|${ord}JLPTin${year}`, "i");
  const res = { apertura: false, cierre: false };
  for (const bloque of html.split(/<dt\b[^>]*>/i).slice(1)) {
    const [dt, resto = ""] = bloque.split(/<\/dt>/i);
    const titulo = limpiar(dt),
      cuerpo = limpiar(resto.split(/<\/dl>/i)[0]);
    if (!tema.test(titulo) || !/application|申込|申し込|出願/i.test(titulo))
      continue;
    if (
      /closingofthe(test)?application|(申込|出願)(み)?(受付)?(は)?終了/i.test(
        titulo,
      )
    )
      res.cierre = true;
    // Un aviso previo ("empezará el día X") no cuenta como apertura
    else if (
      /(opening|start)ofthe(test)?application|(申込|申し込み|出願)(受付)?開始/i.test(
        titulo,
      ) &&
      !/willstartfrom|から開始(\(かいし\))?します/i.test(cuerpo)
    )
      res.apertura = true;
  }
  return res;
}

export function analizar(home, guia, year, round, ahora, nota = {}) {
  const nombre = `${year}年第${round}回`;
  const m = guia.match(
    new RegExp(
      `申込(?:み)?受付期間[^0-9]{0,15}${year}年(\\d+)月(\\d+)日[^0-9]{0,15}(?:${year}年)?(\\d+)月(\\d+)日[^0-9]{0,10}(?:(\\d+)時)?`,
    ),
  );
  let inicio,
    fin,
    fechas = "";
  if (m) {
    const [, m1, d1, m2, d2, h = "17"] = m;
    inicio = Date.UTC(year, m1 - 1, d1, -9);
    fin = Date.UTC(year, m2 - 1, d2, h - 9);
    fechas = `del ${d1}/${m1} al ${d2}/${m2}/${year} (hasta las ${h}:00)`;
  }
  const hay = (re) => new RegExp(`${nombre}[^。▶]{0,40}${re}`).test(home);
  let fase = "sin_fechas";
  if (nota.cierre || hay("申込(み)?受付(は)?終了") || (fin && ahora > fin))
    fase = "cerradas";
  else if (hay("申込(み)?受付を?開始しました") || (inicio && ahora >= inicio))
    fase = "abiertas";
  else if (m) fase = "con_fechas";
  else if (nota.apertura) fase = "abiertas"; // sin fechas legibles, manda el anuncio
  // Red de seguridad en inglés (limpiar() ya quitó los espacios)
  const ord = `${round}(?:st|nd)`; // tolera erratas como "1nd"
  const ingles = new RegExp(
    `application[^.▶]{0,30}${ord}JLPTin${year}|${ord}JLPTapplicationin${year}`,
    "i",
  ).test(home);
  const aviso = !m && (hay("(の)?(受験)?(申込|申し込|出願)") || ingles);
  return { fase, fechas, aviso };
}

async function leer(url) {
  const r = await fetch(url, {
    headers: { "user-agent": "aviso-jlpt-personal" },
    signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status} en ${url}`);
  return r.text();
}

async function revisar(c) {
  const { year, round } = c;
  const html = await leer(HOME);
  if (!html.includes("jees-jlpt"))
    throw new Error("La portada no tiene el formato esperado");
  const link = html.match(
    new RegExp(`href=["']([^"']*info/${year}-${round}jisshian+ai\\.html)`),
  );
  const url = link ? new URL(link[1], HOME).href : HOME;
  const guia = link ? limpiar(await leer(url)) : "";
  const home = limpiar(html);
  return {
    ...analizar(
      home,
      guia || home,
      year,
      round,
      Date.now(),
      noticias(html, year, round),
    ),
    url,
    guia: Boolean(link),
    lista: titulos(html),
    c,
  };
}

function texto(r, nuevas = []) {
  const hoy = new Intl.DateTimeFormat("es", {
    timeZone: "Asia/Tokyo",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date());
  const t = {
    sin_fechas: r.guia
      ? "ya salió la guía, pero no pude leer las fechas."
      : "aún no hay fechas oficiales de inscripción.",
    con_fechas: `📅 ya hay fechas de inscripción: ${r.fechas}. Todavía no abren.`,
    abiertas: `🚨 las inscripciones deberían estar ABIERTAS ${r.fechas}. ¡Entra ya a MyJLPT!`,
    cerradas: "⛔ las inscripciones están cerradas.",
  }[r.fase];
  const extra = r.aviso
    ? "\n⚠️ Hay un aviso sobre la inscripción que no pude interpretar. Revísalo."
    : "";
  const news = nuevas.length
    ? `\n\nNoticias nuevas:\n• ${nuevas.slice(0, 5).join("\n• ")}`
    : "";
  return `A hoy (${hoy}, Japón), JLPT ${r.c.year}, ${r.c.round === 1 ? "julio" : "diciembre"}: ${t}${extra}${news}\n${r.url}`;
}

const tg = async (env, metodo, datos) => {
  const r = await fetch(
    `https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/${metodo}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(datos),
      signal: AbortSignal.timeout(15000),
    },
  );
  if (!r.ok) throw new Error(`Telegram ${r.status}`);
};

async function correo(env, mensaje) {
  const r = await fetch(env.MAIL_URL, {
    method: "POST",
    body: JSON.stringify({ key: env.MAIL_KEY, mensaje }),
  });
  if ((await r.text()) !== "ok") throw new Error("Falló el correo de respaldo");
}

async function enviar(env, mensaje, boton) {
  try {
    await tg(env, "sendMessage", {
      chat_id: env.CHAT_ID,
      text: mensaje,
      ...(boton && {
        reply_markup: {
          inline_keyboard: [[{ text: "✅ Enterado", callback_data: boton }]],
        },
      }),
    });
  } catch (e) {
    console.error(e.message);
    await correo(env, mensaje);
  }
}

const fechaJST = (ms) => new Date(ms + 9 * 3600e3).toISOString().slice(0, 10);

async function tarea(env, momento) {
  const c = convocatoria(momento, env.FORZAR);
  const inscrito = await env.ESTADO.get("inscrito");
  // Tras /inscrito: silencio hasta la ventana de la siguiente convocatoria
  if (inscrito && (inscrito === c.id || !c.enVentana)) return;
  const jst = new Date(momento + 9 * 3600e3);
  const hora = jst.getUTCMinutes() === 0 ? jst.getUTCHours() : -1;
  const previo = JSON.parse((await env.ESTADO.get("estado")) || "{}");
  let r;
  try {
    r = await revisar(c);
  } catch (e) {
    const fallos = (previo.fallos || 0) + 1;
    const toca = c.enVentana ? HORAS.includes(hora) : hora === HORA_NOCHE;
    if (fallos === 3 || toca)
      await enviar(
        env,
        `⚠️ No pude revisar JEES (${e.message}). Revisa a mano: ${HOME}`,
      );
    await env.ESTADO.put("estado", JSON.stringify({ ...previo, fallos }));
    return;
  }
  const clave = `${r.fase}|${r.fechas}|${r.aviso}|${r.guia}`;
  const base = previo.id === c.id ? previo.clave : undefined;
  const cambio =
    clave !== base &&
    Boolean(base || r.fase !== "sin_fechas" || r.aviso || r.guia);

  let boton,
    resumen = false;
  if (r.fase === "abiertas") {
    if ((await env.ESTADO.get("ack_a")) !== c.id)
      boton = `a:${c.id}`; // cada 20 min
    else resumen = HORAS.includes(hora);
  } else if (r.fase === "cerradas") {
    resumen = hora === HORA_NOCHE;
  } else if (r.guia || r.fase === "con_fechas") {
    if ((await env.ESTADO.get("ack_g")) !== c.id) {
      resumen = hora === 8;
      if (resumen || cambio) boton = `g:${c.id}`;
    }
  } else if (c.enVentana) {
    if (
      HORAS.includes(hora) &&
      (await env.ESTADO.get("ack_d")) !== fechaJST(momento)
    ) {
      resumen = true;
      boton = "d";
    }
  } else {
    resumen = hora === HORA_NOCHE;
  }

  const guardadas = await env.ESTADO.get("noticias");
  const vistas = JSON.parse(guardadas || "[]");
  // En la primera ejecución no se listan las noticias antiguas
  const nuevas = guardadas ? r.lista.filter((t) => !vistas.includes(t)) : [];
  const mandar = cambio || resumen || Boolean(boton);
  if (mandar) await enviar(env, texto(r, nuevas), boton);
  if (!guardadas || (mandar && nuevas.length))
    await env.ESTADO.put("noticias", JSON.stringify(r.lista));
  if (clave !== base || previo.fallos)
    await env.ESTADO.put("estado", JSON.stringify({ id: c.id, clave }));
}

async function telegram(env, u) {
  const q = u.callback_query;
  const chat = q ? q.message?.chat.id : u.message?.chat.id;
  if (String(chat) !== env.CHAT_ID) return;
  const c = convocatoria(Date.now(), env.FORZAR);
  if (q) {
    const [tipo, id] = q.data.split(":");
    if (tipo === "d") await env.ESTADO.put("ack_d", fechaJST(Date.now()));
    else await env.ESTADO.put(`ack_${tipo}`, id);
    const resp = {
      d: "Por hoy no envío más resúmenes.",
      g: "Visto. Te aviso cuando abran las inscripciones.",
      a: "Enterado. Ahora solo te recordaré a las 8, 11, 16 y 18. Envía /inscrito al matricularte.",
    }[tipo];
    await tg(env, "answerCallbackQuery", {
      callback_query_id: q.id,
      text: "Anotado",
    });
    if (resp) await enviar(env, resp);
    return;
  }
  const orden = u.message.text?.split(/[ @]/)[0];
  if (orden === "/inscrito") {
    await env.ESTADO.put("inscrito", c.id);
    await enviar(
      env,
      "🎉 ¡Felicidades! Guardo silencio hasta la siguiente convocatoria.",
    );
  } else if (orden === "/reiniciar") {
    for (const k of [
      "inscrito",
      "ack_a",
      "ack_g",
      "ack_d",
      "estado",
      "noticias",
    ])
      await env.ESTADO.delete(k);
    await enviar(env, "Bot reiniciado.");
  } else if (orden === "/estado") {
    await enviar(env, texto(await revisar(c)));
  } else if (orden === "/probarcorreo") {
    await correo(env, "Prueba del correo de respaldo");
    await enviar(env, "Correo de prueba enviado.");
  }
}

export default {
  async scheduled(evento, env) {
    await tarea(env, evento.scheduledTime);
  },
  async fetch(req, env) {
    if (
      req.method !== "POST" ||
      req.headers.get("x-telegram-bot-api-secret-token") !== env.WEBHOOK_SECRET
    ) {
      return new Response("No", { status: 403 });
    }
    try {
      await telegram(env, await req.json());
    } catch (e) {
      console.error(e.message);
    }
    return new Response("ok"); // evita reintentos de Telegram
  },
};
