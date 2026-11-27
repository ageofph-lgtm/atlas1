import React, { useState, useEffect, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { listarTudo } from "@/components/atlas/carregarTudo";
import { useToast } from "@/components/ui/use-toast";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RefreshCw, ArrowRight, ArrowLeft, Loader2, Package, User, Zap, SearchX, AlertTriangle, CalendarClock } from "lucide-react";
import LocalizarMaquinaModal from "@/components/atlas/LocalizarMaquinaModal";
import FilterBar from "@/components/atlas/FilterBar";
import ResumoPesquisaMultipla from "@/components/atlas/ResumoPesquisaMultipla";
import PlacaScanner from "@/components/atlas/PlacaScanner";
import { validateConeNumber } from "@/components/atlas/coneUtils";
import { CATEGORIA_CONE_MAP, CONE_COLORS } from "@/components/atlas/constants";
import { format } from "date-fns";
import { useSyncWatcher } from "@/hooks/useSyncWatcher";
import { estadoEfetivo, passesCicloFilters, hasFiltrosAtivos, FILTROS_VAZIOS, LIBERTAR_CONE, rotuloDoEstado, ESTADOS_EM_PREPARACAO, reservaAtiva } from "@/components/atlas/cicloUtils";
import { paraSaida } from "@/components/atlas/ocupacaoPatio";
import AvisoTruncado from "@/components/atlas/AvisoTruncado";
import { registarRetorno } from "@/components/atlas/registarRetorno";
import { sincronizarConeNoWatcher } from "@/components/atlas/syncCone";
import { notificarSaida, notificarRetorno } from "@/components/atlas/mensagens";
import { matchCicloSearch } from "@/components/atlas/searchUtils";
import { ordenarPorPesquisaDeModelo } from "@/lib/modeloSearch";
import MaquinaNotas from "@/components/atlas/MaquinaNotas";
import CopyableNS from "@/components/ui/CopyableNS";
import FotosMaquina from "@/components/atlas/FotosMaquina";
import { subirParaOArmazenamento } from "@/components/atlas/FotosDaMaquina";
import { podeGerirFotos, camposDoMovimento, conjuntoAtual } from "@/components/atlas/fotosMaquina";

/** Os ciclos de que a página precisa: o pátio todo e as alugadas (ver `paraSaida`). */
const lerParaSaida = async () => {
  const lidos = await listarTudo(base44.entities.Ciclo);
  return { ...paraSaida(lidos.registos), truncado: lidos.truncado };
};

/** O cone da máquina, para quem procurou por ele confirmar que é esta. */
function ConeDe({ ciclo }) {
  if (!ciclo?.cone_numero) return null;
  const bg = CONE_COLORS.find((c) => c.value === ciclo.cone_cor)?.bg || "bg-slate-500";
  return (
    <span className="inline-flex items-center gap-1 text-xs text-slate-400">
      <span className={`w-2.5 h-2.5 rounded-full ${bg}`} />
      cone {ciclo.cone_numero}
    </span>
  );
}

export default function Saida({ currentUser }) {
  const { toast } = useToast();
  const autor = currentUser?.full_name || currentUser?.perfil || "system";

  const [prontas, setProntas] = useState([]);
  // As que estão cá mas não prontas: também podem sair, com um aviso.
  const [outras, setOutras] = useState([]);
  const [truncado, setTruncado] = useState(false);
  const [alugadas, setAlugadas] = useState([]);
  const [maquinas, setMaquinas] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [acting, setActing] = useState(null);
  const [saidaModal, setSaidaModal] = useState(null); // ciclo being given saída
  const [cliente, setCliente] = useState("");
  const [tipoSaida, setTipoSaida] = useState("alugada");
  // Bateria e carregador que saem com a máquina, lidos da chapa de características.
  const [bateria, setBateria] = useState({ ns: "", foto_url: "" });
  const [carregador, setCarregador] = useState({ ns: "", foto_url: "" });
  // As fotos do movimento ficam aqui até se confirmar: só então rodam no cartão
  // (as novas passam a atuais, as que lá estavam ficam como anteriores).
  const [fotosSaida, setFotosSaida] = useState({ fotos: [], miniaturas: {} });
  const [fotosRetorno, setFotosRetorno] = useState({ fotos: [], miniaturas: {} });
  const [localizarSaida, setLocalizarSaida] = useState(false);
  const [localizarRetorno, setLocalizarRetorno] = useState(false);
  const [retornoModal, setRetornoModal] = useState(null);
  const [retornoConeNumero, setRetornoConeNumero] = useState("");
  const [retornoConeError, setRetornoConeError] = useState("");
  const [retornoEstado, setRetornoEstado] = useState("classificada");
  const [searchQuery, setSearchQuery] = useState("");
  const [filters, setFilters] = useState(FILTROS_VAZIOS);
  const [soReservadas, setSoReservadas] = useState(false);

  const loadData = async (silent = false) => {
    if (!silent) setIsLoading(true);
    try {
      const lidos = await lerParaSaida();
      setProntas(lidos.prontas);
      setOutras(lidos.outras);
      setAlugadas(lidos.alugadas);
      setTruncado(lidos.truncado);
      const allMaquinas = (await listarTudo(base44.entities.Maquina)).registos;
      setMaquinas(allMaquinas);
    } catch (e) {
      console.error(e);
    }
    if (!silent) setIsLoading(false);
  };

  useEffect(() => {
    loadData();
  }, []);

  useSyncWatcher(loadData);

  const maquinaMap = useMemo(() => {
    const map = {};
    maquinas.forEach((m) => {
      map[m.id] = m;
      if (m.serie) map["serie:" + m.serie] = m;
    });
    return map;
  }, [maquinas]);

  const getMaquina = (c) => maquinaMap[c.maquina_id] || (c.serie && maquinaMap["serie:" + c.serie]) || null;

  /**
   * Recarrega sem pôr o ecrã em spinner.
   *
   * `loadData()` sem argumento levanta o `isLoading`, o que troca a lista
   * inteira por um indicador e desmonta o que estiver aberto por cima. Depois
   * de tirar uma fotografia isso fechava o modal e obrigava a procurar a
   * máquina outra vez para tirar a seguinte.
   */
  const recarregarSilencioso = () => loadData(true);

  // A página é de acção rápida, não de catálogo: só listamos cards quando o
  // utilizador procura alguma coisa, para a lista toda não poluir o ecrã.
  // O chip RESERVADAS acende as listas: sem procura nem filtro elas estão fechadas.
  const aProcurar = !!searchQuery.trim() || hasFiltrosAtivos(filters) || soReservadas;

  // Reservadas que estão no pátio — as que já saíram cumpriram a reserva.
  const totalReservadas = [...prontas, ...outras].filter(reservaAtiva).length;

  // Numa pesquisa de modelo («exv 14») a correspondência exata vem à frente.
  const aplicar = (items) =>
    ordenarPorPesquisaDeModelo(
      items.filter((c) => {
        const m = getMaquina(c);
        return (
          passesCicloFilters(c, m, filters) &&
          matchCicloSearch(c, m, searchQuery) &&
          (!soReservadas || reservaAtiva(c))
        );
      }),
      searchQuery,
      getMaquina
    );

  const filteredProntas = useMemo(() => aplicar(prontas), [prontas, maquinas, filters, searchQuery, soReservadas]);
  const filteredOutras = useMemo(() => aplicar(outras), [outras, maquinas, filters, searchQuery, soReservadas]);
  const filteredAlugadas = useMemo(() => aplicar(alugadas), [alugadas, maquinas, filters, searchQuery, soReservadas]);

  // Universo do resumo de vários NS: as três listas, com os filtros mas sem a pesquisa.
  const ciclosParaResumo = useMemo(
    () => [...prontas, ...outras, ...alugadas].filter((c) => passesCicloFilters(c, getMaquina(c), filters)),
    [prontas, outras, alugadas, maquinas, filters]
  );

  const handleFilterChange = (key, value) => setFilters((prev) => ({ ...prev, [key]: value }));

  const openSaidaModal = (ciclo) => {
    setSaidaModal(ciclo);
    setCliente(ciclo.reserva_cliente || "");
    setTipoSaida("alugada");
    setBateria({ ns: ciclo.bateria_ns || "", foto_url: ciclo.bateria_foto_url || "" });
    setCarregador({ ns: ciclo.carregador_ns || "", foto_url: ciclo.carregador_foto_url || "" });
    setFotosSaida({ fotos: [], miniaturas: {} });
  };

  /** Grava as fotos de um movimento na máquina, se as houver (ver `camposDoMovimento`). */
  const gravarFotosDoMovimento = async (ciclo, conjunto, momento) => {
    const maquina = getMaquina(ciclo);
    const campos = camposDoMovimento(maquina, conjunto.fotos, conjunto.miniaturas, { momento });
    if (maquina?.id && Object.keys(campos).length) await base44.entities.Maquina.update(maquina.id, campos);
  };

  const handleDarSaida = async () => {
    if (!saidaModal) return;
    setActing(saidaModal.id);
    try {
      const now = new Date().toISOString();
      // Já não é sempre "pronta": sai de onde estava (ver `paraSaida`). Lido
      // antes de gravar, para não depender do objeto que a gravação devolve.
      const deEstado = saidaModal.estado || estadoEfetivo(saidaModal);
      // Uma máquina vendida não volta: o ciclo fecha já. Alugada fica a aguardar retorno.
      const vendida = tipoSaida === "vendida";
      const novoEstado = vendida ? "fechado" : "em_aluguer";
      const updateData = {
        estado: novoEstado,
        data_saida: now,
        tipo_saida: tipoSaida,
        // O cone é um objeto físico: fica no pátio e vai para outra máquina.
        // Sem isto o número continuava preso a quem já não está cá, e a máquina
        // que saiu aparecia com cone nas listas.
        ...LIBERTAR_CONE,
        bateria_ns: bateria.ns,
        bateria_foto_url: bateria.foto_url,
        carregador_ns: carregador.ns,
        carregador_foto_url: carregador.foto_url,
      };
      // Update reserva_cliente if changed or set
      if (cliente && cliente !== saidaModal.reserva_cliente) {
        updateData.reserva_cliente = cliente;
      }
      // As fotos primeiro: se a saída falhar a seguir e se repetir, as mesmas
      // fotos não rodam outra vez (ver `rodarFotos`).
      await gravarFotosDoMovimento(saidaModal, fotosSaida, "saida");
      await base44.entities.Ciclo.update(saidaModal.id, updateData);
      await base44.entities.EventoCiclo.create({
        ciclo_id: saidaModal.id,
        serie: saidaModal.serie,
        de_estado: deEstado,
        para_estado: novoEstado,
        autor,
        nota: `${vendida ? "Venda" : "Saída para aluguer"}${cliente ? ` — ${cliente}` : ""}`,
      });
      await notificarSaida(saidaModal, { autor, tipoSaida, cliente });
      // O cone ficou no pátio — libertá-lo também na O.S. do Watcher.
      sincronizarConeNoWatcher(saidaModal.id);

      toast({
        title: vendida ? "✓ Venda registada" : "✓ Saída registada",
        description: `NS: ${saidaModal.serie}`,
      });
      setSaidaModal(null);
      setCliente("");
      setTipoSaida("alugada");
      setBateria({ ns: "", foto_url: "" });
      setCarregador({ ns: "", foto_url: "" });
      setFotosSaida({ fotos: [], miniaturas: {} });
      loadData();
    } catch (err) {
      toast({ variant: "destructive", title: "Erro", description: err.message });
    }
    setActing(null);
  };

  const openRetornoModal = (ciclo) => {
    setRetornoModal(ciclo);
    setRetornoConeNumero("");
    setRetornoConeError("");
    setRetornoEstado("classificada");
    setFotosRetorno({ fotos: [], miniaturas: {} });
  };

  const validateRetornoCone = async () => {
    if (!retornoModal) return;
    const cor = CATEGORIA_CONE_MAP[retornoModal.categoria];
    if (!cor || !retornoConeNumero) { setRetornoConeError(""); return; }
    const result = await validateConeNumber(retornoModal.categoria, retornoConeNumero, retornoModal.id);
    if (!result.free) {
      setRetornoConeError(`Cone ${retornoConeNumero} ${cor} já está em uso — NS ${result.conflito.serie}`);
    } else {
      setRetornoConeError("");
    }
  };

  const handleRetorno = async () => {
    if (!retornoModal) return;
    setActing(retornoModal.id);
    try {
      const res = await registarRetorno(retornoModal, { coneNumero: retornoConeNumero, autor, estadoRegresso: retornoEstado });
      if (!res.ok) {
        setRetornoConeError(res.erro);
        setActing(null);
        return;
      }
      // O retorno já ficou registado; uma falha a gravar as fotos não o desfaz,
      // mas tem de se saber.
      let fotosFalharam = false;
      try {
        await gravarFotosDoMovimento(retornoModal, fotosRetorno, "entrada");
      } catch (_e) {
        fotosFalharam = true;
      }
      await notificarRetorno(retornoModal, { autor, dias: res.dias });
      toast({
        title: "✓ Retorno registado",
        description: `${retornoModal.serie} — ${res.dias} dias · de volta ao pátio`
          + (fotosFalharam ? ". As fotos não ficaram gravadas: junte-as no cartão da máquina." : ""),
      });
      setRetornoModal(null);
      setRetornoConeNumero("");
      setRetornoConeError("");
      loadData();
    } catch (err) {
      toast({ variant: "destructive", title: "Erro", description: err.message });
    }
    setActing(null);
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-20">
        <div className="w-8 h-8 border-2 border-amber-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      {truncado && <div className="lg:col-span-2"><AvisoTruncado truncado /></div>}

      {/* Acções rápidas — o caminho normal desta página */}
      <div className="lg:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-3">
        <button
          onClick={() => setLocalizarSaida(true)}
          className="w-full py-3 bg-amber-500 hover:bg-amber-600 text-slate-900 font-bold rounded-lg flex items-center justify-center gap-2 transition-colors"
        >
          <Zap className="w-5 h-5" />
          PROCURAR PARA SAÍDA
        </button>
        <button
          onClick={() => setLocalizarRetorno(true)}
          className="w-full py-3 bg-cyan-600 hover:bg-cyan-700 text-white font-bold rounded-lg flex items-center justify-center gap-2 transition-colors"
        >
          <ArrowLeft className="w-5 h-5" />
          PROCURAR PARA RETORNO
        </button>
      </div>

      {/* Pesquisa + filtros (os painéis já separam por estado) */}
      <div className="lg:col-span-2">
        <FilterBar
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          filters={filters}
          onFilterChange={handleFilterChange}
          showEstado={false}
          placeholder="Procurar máquina por série, modelo, specs, cone, cliente..."
          modelosDisponiveis={maquinas.map((m) => m.modelo)}
          maquinas={maquinas}
        />
        <ResumoPesquisaMultipla searchQuery={searchQuery} ciclos={ciclosParaResumo} onSearchChange={setSearchQuery} />
        <div className="flex items-center gap-2">
          {!aProcurar && (
            <div className="flex items-center gap-2 text-xs text-slate-500 glass border border-slate-700 rounded-lg px-3 py-2 flex-1 min-w-0">
              <SearchX className="w-4 h-4 flex-shrink-0 opacity-60" />
              <span>
                Pesquise ou aplique um filtro para ver as máquinas.
                <span className="text-slate-400"> {prontas.length} prontas · {outras.length} outras no pátio · {alugadas.length} em aluguer.</span>
              </span>
            </div>
          )}
          <button
            onClick={() => setSoReservadas((v) => !v)}
            title="Mostrar só as máquinas com reserva por cumprir"
            className={`ml-auto flex-shrink-0 flex items-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-bold transition-colors ${
              soReservadas
                ? "bg-cyan-500 border-cyan-500 text-slate-900"
                : "bg-slate-800 border-slate-700 text-cyan-400 hover:border-cyan-500/50"
            }`}
          >
            <CalendarClock className="w-4 h-4" />
            Reservadas ({totalReservadas})
          </button>
          <button
            onClick={loadData}
            title="Recarregar"
            className="flex-shrink-0 p-2 bg-slate-800 border border-slate-700 rounded-lg text-slate-400 hover:text-amber-400"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Panel A: Prontas */}
      <div className={aProcurar ? "" : "hidden"}>
        <div className="flex items-center gap-2 mb-4">
          <span className="w-2 h-2 rounded-full bg-green-500" />
          <h2 className="text-sm font-bold uppercase tracking-wide text-green-400">Prontas para Saída</h2>
          <span className="text-xs text-slate-500">({filteredProntas.length} de {prontas.length})</span>
        </div>

        {filteredProntas.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-slate-500">
            <Package className="w-10 h-10 mb-2 opacity-30" />
            <p className="text-sm">Nenhuma máquina pronta encontrada</p>
          </div>
        ) : (
          <div className="space-y-3">
            {filteredProntas.map((c) => {
              const m = getMaquina(c);
              return (
                <div key={c.id} className="glass border border-green-500/20 rounded-lg p-4">
                  <div className="mb-2">
                    <CopyableNS as="h3" serie={c.serie} className="num text-2xl font-black tracking-wider text-slate-100 break-all" />
                    <p className="text-sm text-slate-400">{m?.modelo || "—"} {m?.ano && `· ${m.ano}`}</p>
                    <div className="flex items-center gap-3 flex-wrap mt-1">
                      <ConeDe ciclo={c} />
                      {c.data_pronta && (
                        <p className="text-xs text-slate-500">Pronta desde: {format(new Date(c.data_pronta), "dd/MM HH:mm")}</p>
                      )}
                    </div>
                  </div>
                  {reservaAtiva(c) && (
                    <div className="mb-2 bg-cyan-500/10 border border-cyan-500/30 rounded px-2 py-1 text-xs text-cyan-400">
                      RESERVADA · {c.reserva_cliente}
                      {c.reserva_data && ` · ${format(new Date(c.reserva_data), "dd/MM")}`}
                    </div>
                  )}
                  <div className="mb-2">
                    <MaquinaNotas maquina={m} canNotas={currentUser?.perfil !== "visitante"} onSaved={recarregarSilencioso} />
                  </div>
                  <button
                    onClick={() => openSaidaModal(c)}
                    disabled={acting === c.id}
                    className="w-full py-2.5 bg-green-600 hover:bg-green-700 text-white font-bold rounded-lg text-sm flex items-center justify-center gap-2 disabled:opacity-50"
                  >
                    {acting === c.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <ArrowRight className="w-4 h-4" />}
                    Dar Saída
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {/* As que estão cá mas não prontas. Saem na mesma — vendidas tal como
            estão, por exemplo —, mas com o estado à vista e um aviso no modal. */}
        {filteredOutras.length > 0 && (
          <div className="mt-6">
            <div className="flex items-center gap-2 mb-3">
              <span className="w-2 h-2 rounded-full bg-amber-500" />
              <h2 className="text-sm font-bold uppercase tracking-wide text-amber-400">Outras no pátio — não prontas</h2>
              <span className="text-xs text-slate-500">({filteredOutras.length} de {outras.length})</span>
            </div>
            <div className="space-y-3">
              {filteredOutras.map((c) => {
                const m = getMaquina(c);
                return (
                  <div key={c.id} className="glass border border-amber-500/20 rounded-lg p-4">
                    <div className="mb-2">
                      <CopyableNS as="h3" serie={c.serie} className="num text-2xl font-black tracking-wider text-slate-100 break-all" />
                      <p className="text-sm text-slate-400">{m?.modelo || "—"} {m?.ano && `· ${m.ano}`}</p>
                      <div className="flex items-center gap-3 flex-wrap mt-1">
                        <span className="px-1.5 py-0.5 rounded text-[11px] font-bold uppercase bg-amber-500/15 text-amber-300">
                          {rotuloDoEstado(c)}
                        </span>
                        <ConeDe ciclo={c} />
                      </div>
                    </div>
                    {reservaAtiva(c) && (
                      <div className="mb-2 bg-cyan-500/10 border border-cyan-500/30 rounded px-2 py-1 text-xs text-cyan-400">
                        RESERVADA · {c.reserva_cliente}
                      </div>
                    )}
                    <button
                      onClick={() => openSaidaModal(c)}
                      disabled={acting === c.id}
                      className="w-full py-2.5 bg-slate-800 hover:bg-slate-700 border border-amber-500/40 text-amber-300 font-bold rounded-lg text-sm flex items-center justify-center gap-2 disabled:opacity-50"
                    >
                      {acting === c.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <ArrowRight className="w-4 h-4" />}
                      Dar Saída
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Panel B: Em Aluguer — com o chip RESERVADAS ligado não há nada aqui:
          uma máquina que saiu já cumpriu a reserva. */}
      <div className={aProcurar && !soReservadas ? "" : "hidden"}>
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-cyan-500" />
            <h2 className="text-sm font-bold uppercase tracking-wide text-cyan-400">Em Aluguer — Aguardando Retorno</h2>
            <span className="text-xs text-slate-500">({filteredAlugadas.length} de {alugadas.length})</span>
          </div>
        </div>

        {filteredAlugadas.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-slate-500">
            <Package className="w-10 h-10 mb-2 opacity-30" />
            <p className="text-sm">Nenhuma máquina em aluguer encontrada</p>
          </div>
        ) : (
          <div className="space-y-3">
            {filteredAlugadas.map((c) => {
              const m = getMaquina(c);
              const dias = c.data_saida ? Math.ceil((new Date() - new Date(c.data_saida)) / (1000 * 60 * 60 * 24)) : 0;
              return (
                <div key={c.id} className="glass border border-cyan-500/20 rounded-lg p-4">
                  <div className="mb-2">
                    <CopyableNS as="h3" serie={c.serie} className="num text-2xl font-black tracking-wider text-slate-100 break-all" />
                    <p className="text-sm text-slate-400">{m?.modelo || "—"} {m?.ano && `· ${m.ano}`}</p>
                    <p className="text-xs text-cyan-400 mt-1">
                      Saída: {c.data_saida ? format(new Date(c.data_saida), "dd/MM HH:mm") : "—"} · {dias} dias
                    </p>
                    {c.reserva_cliente && (
                      <p className="text-xs text-cyan-400/70 mt-0.5">Cliente: {c.reserva_cliente}</p>
                    )}
                  </div>
                  <div className="mb-2">
                    <MaquinaNotas maquina={m} canNotas={currentUser?.perfil !== "visitante"} onSaved={recarregarSilencioso} />
                  </div>
                  <button
                    onClick={() => openRetornoModal(c)}
                    disabled={acting === c.id}
                    className="w-full py-2.5 bg-cyan-600 hover:bg-cyan-700 text-white font-bold rounded-lg text-sm flex items-center justify-center gap-2 disabled:opacity-50"
                  >
                    {acting === c.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <ArrowLeft className="w-4 h-4" />}
                    Registar Retorno
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Retorno modal */}
      <Dialog open={!!retornoModal} onOpenChange={() => setRetornoModal(null)}>
        <DialogContent className="glass border-slate-700 text-slate-100 max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-slate-100">
              Registar Retorno — <CopyableNS serie={retornoModal?.serie} />
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            {retornoModal && CATEGORIA_CONE_MAP[retornoModal.categoria] && (
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium text-slate-400">CONE:</span>
                  <span className="flex items-center gap-1.5 px-2 py-1 rounded bg-slate-700/50 text-slate-200 text-sm font-bold uppercase">
                    <span className={`w-3 h-3 rounded-full ${CONE_COLORS.find((c) => c.value === CATEGORIA_CONE_MAP[retornoModal.categoria])?.bg}`} />
                    {CATEGORIA_CONE_MAP[retornoModal.categoria]}
                  </span>
                </div>
                <div>
                  <Label className="text-slate-400 text-xs mb-1.5 block">Nº do cone (número físico)</Label>
                  <Input
                    type="text"
                    inputMode="numeric"
                    value={retornoConeNumero}
                    onChange={(e) => { setRetornoConeNumero(e.target.value); setRetornoConeError(""); }}
                    onBlur={validateRetornoCone}
                    placeholder="Nº do cone"
                    className={`bg-slate-900 border-slate-700 text-slate-100 ${retornoConeError ? "border-red-500" : ""}`}
                  />
                  {retornoConeError && (
                    <p className="text-xs text-red-400 mt-1">{retornoConeError}</p>
                  )}
                </div>
              </div>
            )}
            <div>
              <Label className="text-slate-400 text-xs mb-1.5 block">Como volta ao pátio</Label>
              <div className="grid grid-cols-2 gap-2">
                {[
                  { value: "classificada", label: "A FAZER", hint: "precisa de preparação" },
                  { value: "pronta", label: "PRONTA", hint: "volta disponível" },
                ].map((o) => (
                  <button
                    key={o.value}
                    type="button"
                    onClick={() => setRetornoEstado(o.value)}
                    className={`p-2.5 rounded-lg border-2 text-left transition-all ${
                      retornoEstado === o.value ? "border-cyan-500 bg-cyan-500/10" : "border-slate-700 bg-slate-900 hover:border-slate-600"
                    }`}
                  >
                    <span className={`text-xs font-bold ${retornoEstado === o.value ? "text-cyan-300" : "text-slate-400"}`}>{o.label}</span>
                    <p className="text-[10px] text-slate-500 mt-0.5">{o.hint}</p>
                  </button>
                ))}
              </div>
            </div>

            {/* Como a máquina chega, fotografado enquanto está à frente de quem a
                recebe. As fotos da saída ficam guardadas como anteriores, para
                se poder comparar. */}
            <div className="border-t border-slate-700 pt-3">
              <FotosMaquina
                fotos={fotosRetorno.fotos}
                miniaturas={fotosRetorno.miniaturas}
                onGuardar={(fotos, minis) => setFotosRetorno((p) => ({ fotos, miniaturas: { ...p.miniaturas, ...minis } }))}
                podeGerir={podeGerirFotos(currentUser?.perfil)}
                titulo={`Retorno ${retornoModal?.serie || ""}`}
                cabecalho="Fotografias da chegada"
                ajuda="Passam a ser as fotos do cartão. As da saída ficam guardadas como anteriores, para comparar."
                subirFicheiro={subirParaOArmazenamento}
                destaque
                atuais={retornoModal ? conjuntoAtual(getMaquina(retornoModal)) : null}
              />
            </div>

            <p className="text-xs text-slate-500">
              O aluguer fecha com os dias contados e abre-se um ciclo novo com a máquina de volta ao pátio — é assim
              que ela reaparece no inventário.
            </p>
          </div>
          <DialogFooter>
            <Button
              onClick={handleRetorno}
              disabled={acting === retornoModal?.id || !!retornoConeError}
              className="bg-cyan-600 hover:bg-cyan-700 text-white"
            >
              {acting === retornoModal?.id ? <Loader2 className="w-4 h-4 animate-spin mr-1" /> : <ArrowLeft className="w-4 h-4 mr-1" />}
              Confirmar Retorno
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Localizar pela placa — entrega a máquina ao mesmo modal do card */}
      <LocalizarMaquinaModal
        open={localizarSaida}
        onClose={() => setLocalizarSaida(false)}
        onEncontrada={openSaidaModal}
        titulo="Procurar para dar saída"
        estadoAlvo="pronta"
        carregar={async () => {
          const { prontas: p, outras: o } = await lerParaSaida();
          return [...p, ...o];
        }}
        vazioTexto="Nenhuma máquina no pátio"
        Icone={Zap}
      />
      <LocalizarMaquinaModal
        open={localizarRetorno}
        onClose={() => setLocalizarRetorno(false)}
        onEncontrada={openRetornoModal}
        titulo="Procurar para registar retorno"
        estadoAlvo="em_aluguer"
        vazioTexto="Nenhuma máquina em aluguer"
        Icone={ArrowLeft}
        cor="cyan"
      />

      {/* Saída modal */}
      <Dialog open={!!saidaModal} onOpenChange={() => setSaidaModal(null)}>
        <DialogContent className="glass border-slate-700 text-slate-100 max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-slate-100">
              Dar Saída — <CopyableNS serie={saidaModal?.serie} />
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            {saidaModal && estadoEfetivo(saidaModal) !== "pronta" && (
              <div role="alert" className="flex items-start gap-2 text-amber-300 text-xs bg-amber-500/10 border border-amber-500/40 rounded-lg p-3">
                <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                <span>
                  Esta máquina <span className="font-bold">não está pronta</span> — estado{" "}
                  <span className="font-bold uppercase">{rotuloDoEstado(saidaModal)}</span>. Pode sair na mesma, para
                  aluguer ou venda; confirme que é mesmo esta.
                  {saidaModal.watcher_os_id && ESTADOS_EM_PREPARACAO.includes(estadoEfetivo(saidaModal)) &&
                    " Tem O.S. aberta no Watcher: não fecha sozinha."}
                </span>
              </div>
            )}
            <div>
              <Label className="text-slate-400 text-xs mb-1.5 block">Tipo de saída</Label>
              <div className="grid grid-cols-2 gap-2">
                {[
                  { value: "alugada", label: "ALUGADA", hint: "volta ao pátio no retorno" },
                  { value: "vendida", label: "VENDIDA", hint: "sai definitivamente" },
                ].map((o) => (
                  <button
                    key={o.value}
                    type="button"
                    onClick={() => setTipoSaida(o.value)}
                    className={`p-3 rounded-lg border-2 text-left transition-all ${
                      tipoSaida === o.value
                        ? o.value === "vendida"
                          ? "border-purple-500 bg-purple-500/10"
                          : "border-cyan-500 bg-cyan-500/10"
                        : "border-slate-700 bg-slate-900 hover:border-slate-600"
                    }`}
                  >
                    <span
                      className={`text-sm font-bold ${
                        tipoSaida === o.value
                          ? o.value === "vendida" ? "text-purple-300" : "text-cyan-300"
                          : "text-slate-400"
                      }`}
                    >
                      {o.label}
                    </span>
                    <p className="text-[10px] text-slate-500 mt-0.5">{o.hint}</p>
                  </button>
                ))}
              </div>
            </div>

            <div>
              <Label className="text-slate-400 text-xs mb-1.5 flex items-center gap-1.5">
                <User className="w-3.5 h-3.5" /> Cliente
              </Label>
              <Input
                value={cliente}
                onChange={(e) => setCliente(e.target.value)}
                placeholder="Nome do cliente"
                className="bg-slate-900 border-slate-700 text-slate-100"
                autoFocus
              />
              {saidaModal?.reserva_cliente && (
                <p className="text-xs text-cyan-400/70 mt-1">Pré-preenchido da reserva</p>
              )}
            </div>

            <div>
              <Label className="text-slate-400 text-xs mb-1.5 block">
                Bateria e carregador <span className="text-slate-600">· fotografe a chapa, a IA lê o nº de série</span>
              </Label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <PlacaScanner titulo="Bateria" valor={bateria.ns} fotoUrl={bateria.foto_url} onChange={setBateria} />
                <PlacaScanner titulo="Carregador" valor={carregador.ns} fotoUrl={carregador.foto_url} onChange={setCarregador} />
              </div>
              <p className="text-[10px] text-slate-600 mt-1.5">
                Fica guardado no card da máquina. As fotos só abrem quando alguém as clica.
              </p>
            </div>

            {/* O estado em que a máquina sai fica registado enquanto ela ainda
                está à frente de quem a entrega. Depois de sair já não se
                fotografa. As fotos só rodam no cartão ao confirmar a saída. */}
            <div className="border-t border-slate-700 pt-3">
              <FotosMaquina
                fotos={fotosSaida.fotos}
                miniaturas={fotosSaida.miniaturas}
                onGuardar={(fotos, minis) => setFotosSaida((p) => ({ fotos, miniaturas: { ...p.miniaturas, ...minis } }))}
                podeGerir={podeGerirFotos(currentUser?.perfil)}
                titulo={`Saída ${saidaModal?.serie || ""}`}
                cabecalho="Fotografias da saída"
                ajuda="Passam a ser as fotos do cartão ao confirmar a saída. As que lá estão (as da chegada) ficam guardadas como anteriores."
                subirFicheiro={subirParaOArmazenamento}
                destaque
                atuais={saidaModal ? conjuntoAtual(getMaquina(saidaModal)) : null}
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              onClick={handleDarSaida}
              disabled={acting === saidaModal?.id}
              className={tipoSaida === "vendida" ? "bg-purple-600 hover:bg-purple-700 text-white" : "bg-green-600 hover:bg-green-700 text-white"}
            >
              {acting === saidaModal?.id ? <Loader2 className="w-4 h-4 animate-spin mr-1" /> : <ArrowRight className="w-4 h-4 mr-1" />}
              {tipoSaida === "vendida" ? "Confirmar Venda" : "Confirmar Saída"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}