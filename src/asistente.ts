// Golondrina en la agenda: la persona pide las cosas con sus palabras («nuevo turno», «buscar a García»,
// «turnos de hoy») y el asistente abre la pantalla correcta. Aprende qué se usa más y lo sugiere.
// Todo queda en el navegador: no manda nada a ningún servidor.
import { Golondrina, type Accion } from './golondrina/index';

/** Lo que la agenda le deja hacer al asistente. */
export interface PuenteAgenda {
  verAgenda: () => void;
  verPacientes: () => void;
  turnosDeHoy: () => void;
  nuevoTurno: () => void;
  nuevoPaciente: () => void;
  buscarPaciente: (texto: string) => void;
  verRecordatorios: () => void;
  verFinanzas: () => void;
  verObrasSociales: () => void;
  notaRapida: () => void;
}

let puente: PuenteAgenda | null = null;
let golondrina: Golondrina | null = null;

const con = (hacer: (p: PuenteAgenda) => void, listo: string) => () => {
  if (!puente) return 'Todavía se está cargando la agenda. Probá de nuevo en un momento.';
  hacer(puente);
  return listo;
};

const ACCIONES: Accion[] = [
  { id: 'ver-agenda', titulo: 'Ver la agenda', frases: ['ver agenda', 'ir a la agenda', 'calendario', 'mostrame los turnos', 'ver turnos'], ejecutar: con((p) => p.verAgenda(), 'Listo, te muestro la agenda.') },
  { id: 'turnos-de-hoy', titulo: 'Turnos de hoy', frases: ['turnos de hoy', 'que hay hoy', 'agenda de hoy', 'pacientes de hoy'], ejecutar: con((p) => p.turnosDeHoy(), 'Estos son los turnos de hoy.') },
  { id: 'nuevo-turno', titulo: 'Nuevo turno', descripcion: 'agendar un turno', frases: ['nuevo turno', 'agendar turno', 'dar un turno', 'cargar turno', 'anotar turno'], ejecutar: con((p) => p.nuevoTurno(), 'Te abrí el formulario para agendar el turno.') },
  { id: 'ver-pacientes', titulo: 'Ver pacientes', frases: ['ver pacientes', 'lista de pacientes', 'contactos', 'ir a pacientes'], ejecutar: con((p) => p.verPacientes(), 'Listo, te muestro los pacientes.') },
  { id: 'nuevo-paciente', titulo: 'Nuevo paciente', descripcion: 'cargar un paciente', frases: ['nuevo paciente', 'agregar paciente', 'cargar paciente', 'nuevo contacto', 'anotar paciente'], ejecutar: con((p) => p.nuevoPaciente(), 'Te abrí la ficha para cargar el paciente.') },
  {
    id: 'buscar-paciente', titulo: 'Buscar a «{consulta}»', descripcion: 'buscar un paciente por nombre',
    frases: ['buscar a {consulta}', 'buscar paciente {consulta}', 'buscar {consulta}', 'buscame a {consulta}'],
    parametros: [{ nombre: 'consulta', libre: true, requerido: true, pregunta: '¿A quién busco?' }],
    ejecutar: ({ consulta }) => con((p) => p.buscarPaciente(String(consulta)), `Busqué «${consulta}» en los pacientes.`)(),
  },
  { id: 'ver-recordatorios', titulo: 'Recordatorios de llamadas', frases: ['recordatorios', 'a quien tengo que llamar', 'llamadas pendientes', 'ver recordatorios'], ejecutar: con((p) => p.verRecordatorios(), 'Estos son los recordatorios pendientes.') },
  { id: 'ver-finanzas', titulo: 'Resumen de cobros', frases: ['finanzas', 'resumen de cobros', 'cuanto se cobro', 'ver cobros', 'ingresos'], ejecutar: con((p) => p.verFinanzas(), 'Te abrí el resumen de cobros.') },
  { id: 'ver-obras-sociales', titulo: 'Carpeta de obras sociales', frases: ['obras sociales', 'carpeta de obras sociales', 'archivos de obra social', 'planillas'], ejecutar: con((p) => p.verObrasSociales(), 'Te abrí la carpeta de obras sociales.') },
  { id: 'nota-rapida', titulo: 'Nota rápida', frases: ['nota rapida', 'anotar algo', 'nueva nota', 'tomar nota'], ejecutar: con((p) => p.notaRapida(), 'Te abrí una nota rápida.') },
];

export const asistente = {
  /** La agenda conecta sus funciones (se actualiza en cada render). */
  conectar(p: PuenteAgenda) { puente = p; },
  montar() {
    if (golondrina) return;
    golondrina = new Golondrina({
      app: 'agenda-odontologica',
      acciones: ACCIONES,
      colorPrimario: '#0d9488',
      saludo: '¡Hola! Soy Golondrina. Pedime «nuevo turno», «turnos de hoy» o «buscar a…» y lo abro por vos.',
    });
    golondrina.montar();
  },
  destruir() { golondrina?.destruir(); golondrina = null; puente = null; },
  contexto(pantalla: string) { golondrina?.contexto(pantalla, {}); },
};
