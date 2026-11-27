import { base44 } from "@/api/base44Client";
import {
  CATEGORIAS_SEM_ESTADO,
  ESTADOS_TERMINAIS,
  MODELO_FAMILIAS,
  MODELO_FAMILIA_OUTRAS,
  CONE_COLORS,
  ESTADO_CONFIG,
  CATEGORIA_CONFIG,
} from "@/components/atlas/constants";
import { capacidadeDoModelo, textoNormalizado } from "@/lib/modeloSearch";

export const isCategoriaSemEstado = (categoria) => CATEGORIAS_SEM_ESTADO.includes(categoria);

/**
 * Estado a usar em todo o lado (badges, abas, filtros).
 * Sucata e indefinida não seguem o fluxo de preparação: ficam em "indefinido",
 * por isso nunca aparecem em POR FAZER / PRONTAS. Estados terminais
 * (em aluguer, retorno, fechado) são factos do ciclo e mantêm-se.
 */
export const estadoEfetivo = (ciclo) => {
  if (!ciclo) return null;
  if (isCategoriaSemEstado(ciclo.categoria) && !ESTADOS_TERMINAIS.includes(ciclo.estado)) {
    return "indefinido";
  }
  return ciclo.estado;
};

/**
 * Como se diz o estado de uma máquina a quem a vai movimentar. Uma sucata ou
 * indefinida não tem estado de fluxo: diz-se a categoria, que é o que conta.
 */
export const rotuloDoEstado = (ciclo) => {
  const estado = estadoEfetivo(ciclo);
  if (estado === "indefinido" && ciclo?.categoria) return CATEGORIA_CONFIG[ciclo.categoria]?.label || "Indefinido";
  return ESTADO_CONFIG[estado]?.label || estado || "—";
};

/**
 * Modelo normalizado para comparação: minúsculas e sem separadores.
 *
 * Os separadores a tirar incluem os traços que o nome do modelo às vezes traz
 * do Word («EXV – SF 14I»): sem isso, um EXV SF com travessão passava por EXV.
 * A regra vive em `modeloSearch.js`, que também corta o modelo em tokens.
 */
export const normalizarModelo = (modelo) => textoNormalizado(modelo);

/**
 * Família de modelo a que a máquina pertence, ou "outras" se não corresponder.
 *
 * Os prefixos são testados antes dos trechos, e pela ordem da lista: é o que
 * separa EXV SF de EXV, já que ambos começam por `exv`.
 */
export const familiaDoModelo = (modelo) => {
  const norm = normalizarModelo(modelo);
  if (!norm) return MODELO_FAMILIA_OUTRAS.value;
  const porPrefixo = MODELO_FAMILIAS.find((f) => f.prefixo && norm.startsWith(f.prefixo));
  if (porPrefixo) return porPrefixo.value;
  const porTrecho = MODELO_FAMILIAS.find((f) => f.match?.some((m) => norm.includes(m)));
  return porTrecho ? porTrecho.value : MODELO_FAMILIA_OUTRAS.value;
};

/**
 * OR entre as famílias selecionadas (lista vazia = sem filtro),
 * para combinar com os restantes filtros em AND.
 */
export const matchModeloFamilia = (maquina, familias) => {
  if (!familias || familias.length === 0) return true;
  return familias.includes(familiaDoModelo(maquina?.modelo));
};

/**
 * Migração suave: tira o estado de fluxo às máquinas já registadas como
 * sucata/indefinida, gravando "indefinido". Falha em silêncio — a UI já usa
 * estadoEfetivo(), portanto o ecrã fica correto mesmo que a gravação não passe.
 * Devolve os ciclos com o estado corrigido em memória.
 */
export const normalizarEstadosIndefinidos = async (ciclos) => {
  const pendentes = ciclos.filter((c) => estadoEfetivo(c) === "indefinido" && c.estado !== "indefinido");
  if (pendentes.length === 0) return ciclos;

  await Promise.all(
    pendentes.map((c) =>
      base44.entities.Ciclo.update(c.id, { estado: "indefinido" }).catch(() => {
        // ignorado — o estado derivado mantém o ecrã correto
      })
    )
  );

  const corrigidos = new Set(pendentes.map((c) => c.id));
  return ciclos.map((c) => (corrigidos.has(c.id) ? { ...c, estado: "indefinido" } : c));
};

/** Texto sem acentos e em minúsculas — para ler baterias escritas à mão. */
const semAcentos = (valor) =>
  String(valor ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();

/**
 * Tecnologia da bateria da máquina: 'chumbo', 'litio' ou 'sem'.
 *
 * O campo `bateria` da máquina é uma lista fechada (chumbo/litio), mas há
 * registos antigos e importados com tudo lá dentro: «Chumbo-Ácido», «Pb»,
 * «lead», «Li-ion», «LiFePO4». Ler só os dois valores oficiais punha metade da
 * frota em "sem bateria" — que é exatamente o que o filtro não deve dizer.
 * Sem bateria é o que não é nem uma coisa nem outra.
 */
export const tipoDeBateria = (maquina) => {
  const texto = semAcentos(maquina?.bateria);
  if (!texto) return "sem";
  if (/liti|litio|lithium|lifepo4|li-?ion|li-?po|\bli\b/.test(texto)) return "litio";
  if (/chumbo|acido|\bpb\b|lead/.test(texto)) return "chumbo";
  return "sem";
};

/** Estado inicial dos filtros partilhado pelas páginas com FilterBar. */
export const FILTROS_VAZIOS = {
  categoria: "all",
  estado: "all",
  mastro: "all",
  vias_mastro: "all",
  tipo_pneu: "all",
  bateria: "all",
  coneCor: "all",
  coneNumero: "",
  modelos: [],
  // Capacidades dentro da família escolhida («EXV → 14»), ver FilterBar.
  capacidades: [],
};

const FILTROS_SELECT = ["categoria", "estado", "mastro", "vias_mastro", "tipo_pneu", "bateria", "coneCor"];

/** True quando o utilizador restringiu alguma coisa (usado para "Limpar filtros"). */
export const hasFiltrosAtivos = (filters = {}) =>
  FILTROS_SELECT.some((k) => filters[k] && filters[k] !== "all") ||
  !!(filters.coneNumero || "").trim() ||
  (filters.modelos?.length || 0) > 0 ||
  (filters.capacidades?.length || 0) > 0;

/**
 * Filtros da FilterBar aplicados a um par ciclo/máquina — partilhado pelo
 * inventário, autorização e saída para não divergirem.
 */
export const passesCicloFilters = (ciclo, maquina, filters = {}) => {
  const ativo = (key) => filters[key] && filters[key] !== "all";
  if (ativo("categoria") && ciclo?.categoria !== filters.categoria) return false;
  if (ativo("estado") && estadoEfetivo(ciclo) !== filters.estado) return false;
  if (ativo("mastro") && maquina?.mastro !== filters.mastro) return false;
  if (ativo("vias_mastro") && maquina?.vias_mastro !== filters.vias_mastro) return false;
  if (ativo("tipo_pneu") && maquina?.tipo_pneu !== filters.tipo_pneu) return false;
  // Bateria pela tecnologia (tolerante a «Pb», «Li-ion», …), ver tipoDeBateria.
  if (ativo("bateria") && tipoDeBateria(maquina) !== filters.bateria) return false;
  // Cone — match exacto em (cor + nº), para os dígitos não apanharem séries.
  if (ativo("coneCor") && ciclo?.cone_cor !== filters.coneCor) return false;
  const coneNum = (filters.coneNumero || "").trim();
  if (coneNum && String(ciclo?.cone_numero ?? "") !== coneNum) return false;
  if (!matchModeloFamilia(maquina, filters.modelos)) return false;
  // Sub-filtro de capacidade dentro da família (EXV → 14), em OR entre as escolhidas.
  const capacidades = filters.capacidades || [];
  if (capacidades.length) {
    const capacidade = capacidadeDoModelo(maquina?.modelo);
    if (!capacidade || !capacidades.includes(capacidade)) return false;
  }
  return true;
};

// Estados em que a máquina está fora do pátio mas o ciclo continua aberto.
// Um ciclo só está mesmo encerrado quando fica "fechado".
export const ESTADOS_FORA_DO_PATIO = ["em_aluguer", "retorno"];

const maisRecente = (campo) => (a, b) => new Date(b[campo] || b.created_date) - new Date(a[campo] || a.created_date);

/**
 * Separa os ciclos por fechar de uma série em dois casos, que pedem respostas
 * diferentes na entrada:
 *  - noPatio → a máquina nunca saiu; registá-la outra vez seria duplicá-la.
 *  - fora    → saiu para aluguer e está a voltar; o ciclo tem de ser fechado
 *              como retorno antes de abrir o novo.
 */
export const classificarCiclosAbertos = (ciclos = []) => {
  const abertos = ciclos.filter((c) => c.estado !== "fechado");
  const fora = abertos.filter((c) => ESTADOS_FORA_DO_PATIO.includes(c.estado));
  const noPatio = abertos.filter((c) => !ESTADOS_FORA_DO_PATIO.includes(c.estado));
  return {
    noPatio: [...noPatio].sort(maisRecente("data_entrada"))[0] || null,
    fora: [...fora].sort(maisRecente("data_saida"))[0] || null,
  };
};

/**
 * Os dois lados do "por fazer", que não são a mesma coisa.
 *
 * Uma máquina classificada está parada à espera de uma decisão da gestão;
 * uma autorizada já tem O.S. no Watcher e está a ser trabalhada. Misturá-las
 * numa contagem só de "em preparação" diz que há trabalho a decorrer onde há
 * trabalho à espera de começar — e é a diferença entre um gargalo na oficina
 * e um gargalo na secretária.
 */
export const ESTADOS_AGUARDAM_AUTORIZACAO = ["entrada", "classificada", "manutencao"];
export const ESTADOS_EM_PREPARACAO = ["autorizada", "em_execucao"];

export const POR_FAZER_ESTADOS = [...ESTADOS_AGUARDAM_AUTORIZACAO, ...ESTADOS_EM_PREPARACAO];

/**
 * Um ciclo fechado é histórico: a máquina já saiu do pátio e aquele ciclo
 * terminou. Fica fora das páginas de operação — vê-lo ao lado do ciclo atual
 * da mesma série só confunde — e aparece no histórico dos relatórios.
 */
export const isHistorico = (ciclo) => estadoEfetivo(ciclo) === "fechado";

/** Prazo combinado para uma reserva ser usada, em dias. */
export const PRAZO_RESERVA_DIAS = 21;

const DIA_MS = 24 * 60 * 60 * 1000;

/**
 * A máquina ainda está cá: o ciclo não fechou e ela não saiu.
 *
 * É o mesmo critério da reserva de pé — e é de propósito. Uma máquina pode ser
 * reservada a qualquer momento enquanto cá estiver, mesmo que ainda esteja em
 * oficina, e uma reserva só deixa de valer quando a máquina sai ou o ciclo
 * fecha. Ter isto escrito uma vez evita que o botão e a contagem discordem.
 */
export const cicloEmPatio = (ciclo) => !!ciclo && ciclo.estado !== "fechado" && !ciclo.data_saida;

/**
 * Tem reserva de pé: há cliente, o ciclo não fechou e a máquina ainda não saiu.
 *
 * Uma máquina que já saiu cumpriu a reserva. É o mesmo critério que a função
 * diária de expiração usa, para a aba RESERVADAS mostrar exatamente o que pode
 * expirar.
 */
export const reservaAtiva = (ciclo) => !!ciclo?.reserva_cliente && cicloEmPatio(ciclo);

/**
 * Se o cartão mostra «Reservar». Basta a máquina estar cá: reservar uma
 * máquina que ainda está em preparação é normal — o cliente já a quer, ela
 * ainda não está pronta. Uma máquina que já saiu (aluguer, retorno ou venda)
 * não se reserva, mesmo que o registo da saída lhe falte.
 */
export const mostrarBotaoReservar = ({ ciclo, canReservar, onReservar }) =>
  !!canReservar &&
  !!onReservar &&
  cicloEmPatio(ciclo) &&
  !ESTADOS_FORA_DO_PATIO.includes(ciclo.estado) &&
  !isVenda(ciclo);

/**
 * Houve reserva e ela cumpriu-se: o cliente fica gravado no ciclo, mas a
 * máquina já saiu (ou o ciclo fechou). O nome continua a ser do cliente — o
 * que muda é que já não é uma reserva de pé.
 */
export const reservaCumprida = (ciclo) => !!ciclo?.reserva_cliente && !reservaAtiva(ciclo);

/** Dias inteiros desde que a reserva foi feita. Nulo quando a reserva não tem relógio. */
export const diasDeReserva = (ciclo, agora = new Date()) => {
  if (!ciclo?.reserva_criada_em) return null;
  const inicio = new Date(ciclo.reserva_criada_em);
  if (Number.isNaN(inicio.getTime())) return null;
  return Math.max(0, Math.floor((agora.getTime() - inicio.getTime()) / DIA_MS));
};

/**
 * O prazo da reserva em texto: quanto falta ou que já passou.
 * Nulo quando a reserva não tem `reserva_criada_em` — sem ponto de partida não
 * há prazo para mostrar.
 */
export const prazoDaReserva = (ciclo, agora = new Date()) => {
  const dias = diasDeReserva(ciclo, agora);
  if (dias === null) return null;
  const restantes = PRAZO_RESERVA_DIAS - dias;
  if (restantes < 0) return { texto: "reserva fora do prazo", tom: "fora" };
  if (restantes === 0) return { texto: "expira hoje", tom: "aviso" };
  if (restantes === 1) return { texto: "expira em 1 dia", tom: "aviso" };
  return { texto: `expira em ${restantes} dias`, tom: restantes <= 3 ? "aviso" : "normal" };
};

/** Filtro das abas, partilhado pelo inventário e pelo histórico dos relatórios. */
export const tabFilterCiclo = (tabKey, ciclo) => {
  const estado = estadoEfetivo(ciclo);
  switch (tabKey) {
    case "todas": return true;
    case "por_fazer": return POR_FAZER_ESTADOS.includes(estado);
    case "prontas": return estado === "pronta";
    case "reservadas": return reservaAtiva(ciclo);
    case "recon": return ciclo.categoria === "recon";
    case "uts": return ciclo.categoria === "uts";
    case "sucata": return ciclo.categoria === "sucata";
    case "indefinida": return ciclo.categoria === "indefinida";
    case "em_aluguer": return estado === "em_aluguer";
    case "fechados": return estado === "fechado";
    default: return false;
  }
};

/**
 * Uma saída é venda só quando está marcada como tal. Os ciclos antigos não
 * têm tipo_saida porque a venda não existia no fluxo — nessa altura toda a
 * saída era aluguer, por isso contá-los como aluguer é a leitura correta.
 */
export const isVenda = (ciclo) => ciclo?.tipo_saida === "vendida";
export const isAluguer = (ciclo) => !!ciclo?.data_saida && !isVenda(ciclo);

/**
 * Estados do circuito da oficina — os que a gestão manda mesmo.
 *
 * Fora desta lista ficam os estados que pertencem a outra pessoa: `autorizada`
 * e `em_execucao` são do Watcher (mexer neles à mão descola o ATLAS da O.S.
 * real), `entrada`, `em_aluguer`, `retorno` e `fechado` são do movimento do
 * pátio, e `indefinido` é decidido pela categoria. Esses continuam só do
 * administrador, que os usa para corrigir registos.
 */
export const ESTADOS_OFICINA = ["classificada", "manutencao", "pronta"];

/**
 * Se a gestão pode mudar o estado desta máquina sem ser administrador.
 *
 * Só dentro do circuito da oficina: uma máquina pronta que precise de uma
 * especificidade volta a "classificada" e entra outra vez na fila de
 * autorização. Uma que esteja alugada ou às mãos do Watcher não se mexe daqui.
 */
export const podeGerirEstadoOficina = (ciclo) =>
  !isCategoriaSemEstado(ciclo?.categoria) && ESTADOS_OFICINA.includes(estadoEfetivo(ciclo));

/**
 * Se este ciclo ainda ocupa o cone que lhe foi dado.
 *
 * O cone é um objeto físico: está no chão, ao lado da máquina, no pátio. Quando
 * a máquina sai — alugada ou vendida — o cone fica cá e vai para outra. Por
 * isso um ciclo fora do pátio, ou já fechado, não ocupa cone nenhum, mesmo que
 * o número continue gravado no registo de quem saiu antes de isto existir.
 *
 * É esta a função que liberta o número para reutilização e que decide se o cone
 * aparece no ecrã. Antes a regra estava escrita três vezes — uma em cada
 * componente que mostra máquinas — e uma quarta vez, com outra lista de
 * estados, dentro da validação de unicidade.
 */
export const cicloOcupaCone = (ciclo) =>
  !isHistorico(ciclo) && !ESTADOS_FORA_DO_PATIO.includes(estadoEfetivo(ciclo));

/**
 * Se uma UTS precisa do badge "UTS" junto ao cone.
 *
 * UTS com cone vermelho não precisa — é a distinção visual natural. UTS com
 * cone amarelo (falta de vermelhos físicos) confunde-se com STR, e o badge é
 * a única forma de as separar à vista. A regra auto-resolve quando os cones
 * vermelhos chegarem: troca-se o cone, o campo fica 'vermelho', o badge some.
 */
export const mostrarBadgeUts = (ciclo) =>
  ciclo?.categoria === "uts" && !!ciclo?.cone_cor && ciclo.cone_cor !== "vermelho";

/** Se há cone para mostrar: ocupa um, tem cor conhecida e tem número. */
export const temCone = (ciclo) =>
  cicloOcupaCone(ciclo) && CONE_COLORS.some((c) => c.value === ciclo?.cone_cor) && !!ciclo?.cone_numero;

/** O que se grava no ciclo quando a máquina sai e o cone fica cá. */
export const LIBERTAR_CONE = { cone_cor: null, cone_numero: null };