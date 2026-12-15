import { ForbiddenException } from '@nestjs/common';
import { SuscripcionesService } from './suscripciones.service.js';
import { AdminService } from '../admin/admin.service.js';

describe('Simulación Integral — Ciclo de Vida de Suscripciones y Prueba de 3 Días', () => {
  const planesCatalogo = [
    {
      id: 1,
      nombre: 'Acceso Gratuito',
      precioDolares: 0,
      duracionDiasVigencia: 3,
      limitePreguntasGratis: 20,
      accesoSimuladoresIlimitados: false,
      accesoAnaliticaAvanzada: false,
      activo: true,
    },
    {
      id: 2,
      nombre: 'Suscripción Mensual Pro',
      precioDolares: 14.99,
      duracionDiasVigencia: 30,
      limitePreguntasGratis: null,
      accesoSimuladoresIlimitados: true,
      accesoAnaliticaAvanzada: true,
      activo: true,
    },
    {
      id: 4,
      nombre: 'Plan Dúo CACES',
      precioDolares: 19.99,
      duracionDiasVigencia: 30,
      limitePreguntasGratis: null,
      accesoSimuladoresIlimitados: true,
      accesoAnaliticaAvanzada: true,
      activo: true,
    },
    {
      id: 3,
      nombre: 'Pase CACES Trimestral',
      precioDolares: 34.99,
      duracionDiasVigencia: 90,
      limitePreguntasGratis: null,
      accesoSimuladoresIlimitados: true,
      accesoAnaliticaAvanzada: true,
      activo: true,
    },
  ];

  let suscripcionesDb: any[];
  let transaccionesDb: any[];
  let prismaMock: any;
  let suscripcionesService: SuscripcionesService;
  let adminService: AdminService;

  beforeEach(() => {
    suscripcionesDb = [];
    transaccionesDb = [];

    const resolverPlan = (planId: number) =>
      planesCatalogo.find((p) => p.id === planId);

    const filtrarSuscripciones = (where: any = {}) =>
      suscripcionesDb.filter((s) => {
        if (where.usuarioId && s.usuarioId !== where.usuarioId) return false;
        if (where.id) {
          if (typeof where.id === 'string' && s.id !== where.id) return false;
          if (where.id.not && s.id === where.id.not) return false;
        }
        if (where.estado) {
          if (typeof where.estado === 'string' && s.estado !== where.estado) return false;
          if (where.estado.in && !where.estado.in.includes(s.estado)) return false;
        }
        if (where.expiraEn?.gt && !(s.expiraEn > where.expiraEn.gt)) return false;
        if (where.expiraEn?.lte && !(s.expiraEn <= where.expiraEn.lte)) return false;
        return true;
      });

    prismaMock = {
      planSuscripcion: {
        findMany: jest.fn(async () => planesCatalogo.filter((p) => p.activo)),
        findFirst: jest.fn(async ({ orderBy, where }: any = {}) => {
          let lista = [...planesCatalogo];
          if (where?.activo) lista = lista.filter((p) => p.activo);
          if (orderBy?.precioDolares === 'desc') {
            lista.sort((a, b) => b.precioDolares - a.precioDolares);
          }
          return lista[0] ?? null;
        }),
      },
      usuarioRol: {
        findMany: jest.fn(async () => [{ rol: { nombre: 'ESTUDIANTE' } }]),
      },
      suscripcionUsuario: {
        updateMany: jest.fn(async ({ where, data }: any) => {
          const targets = filtrarSuscripciones(where);
          targets.forEach((s) => Object.assign(s, data));
          return { count: targets.length };
        }),
        findFirst: jest.fn(async ({ where, orderBy }: any) => {
          const lista = filtrarSuscripciones(where);
          if (orderBy?.expiraEn === 'desc') {
            lista.sort((a, b) => b.expiraEn.getTime() - a.expiraEn.getTime());
          } else if (orderBy?.creadoEn === 'desc') {
            lista.sort((a, b) => b.creadoEn.getTime() - a.creadoEn.getTime());
          }
          const top = lista[0];
          if (!top) return null;
          return {
            ...top,
            plan: resolverPlan(top.planId),
            transacciones: transaccionesDb.filter(
              (t) => t.suscripcionUsuarioId === top.id,
            ),
          };
        }),
        update: jest.fn(async ({ where, data }: any) => {
          const target = suscripcionesDb.find((s) => s.id === where.id);
          if (target) Object.assign(target, data);
          return target;
        }),
      },
      transaccionPago: {
        findUnique: jest.fn(async ({ where }: any) => {
          const tx = transaccionesDb.find((t) => t.id === where.id);
          if (!tx) return null;
          const sub = suscripcionesDb.find((s) => s.id === tx.suscripcionUsuarioId);
          return {
            ...tx,
            suscripcion: sub ? { ...sub, plan: resolverPlan(sub.planId) } : null,
            usuarioPagador: {
              id: tx.usuarioPagadorId,
              correo: 'alumno@caces.ec',
              nombreCompleto: 'Alumno Prueba',
            },
          };
        }),
        update: jest.fn(async ({ where, data }: any) => {
          const tx = transaccionesDb.find((t) => t.id === where.id);
          if (tx) Object.assign(tx, data);
          return tx;
        }),
      },
      $transaction: jest.fn(async (cb: any) => cb(prismaMock)),
    };

    suscripcionesService = new SuscripcionesService(prismaMock);
    adminService = new AdminService(prismaMock);
  });

  it('1. Prueba gratuita de 3 días activa: permite práctica, bloquea simulador Pro y muestra estado GRATUITO', async () => {
    const ahora = new Date();
    suscripcionesDb.push({
      id: 'sub-trial-1',
      usuarioId: 'usr-1',
      planId: 1,
      estado: 'ACTIVA',
      iniciaEn: new Date(ahora.getTime() - 24 * 60 * 60 * 1000),
      expiraEn: new Date(ahora.getTime() + 2 * 24 * 60 * 60 * 1000), // Faltan 2 días
      preguntasGratisConsumidas: 3,
      simuladoresGratisConsumidos: 0,
      creadoEn: ahora,
    });

    const estado = await suscripcionesService.obtenerMiSuscripcion('usr-1');
    expect(estado.estado).toBe('GRATUITO');
    expect(estado.tieneSuscripcionActiva).toBe(true);
    expect(estado.esVigente).toBe(false);
    expect(estado.accesoSimuladores).toBe(false);

    // Práctica permitida durante la prueba
    await expect(
      suscripcionesService.verificarAccesoEstudiante('usr-1', false),
    ).resolves.toBeUndefined();

    // Simulador Pro bloqueado durante la prueba
    await expect(
      suscripcionesService.verificarAccesoEstudiante('usr-1', true),
    ).rejects.toThrow(ForbiddenException);
  });

  it('2. Tras vencer los 3 días de prueba: actualiza BD a VENCIDA y bloquea práctica y simuladores (solo puede comprar plan)', async () => {
    const ahora = new Date();
    suscripcionesDb.push({
      id: 'sub-trial-expired',
      usuarioId: 'usr-2',
      planId: 1,
      estado: 'ACTIVA',
      iniciaEn: new Date(ahora.getTime() - 4 * 24 * 60 * 60 * 1000),
      expiraEn: new Date(ahora.getTime() - 60 * 60 * 1000), // Venció hace 1 hora
      preguntasGratisConsumidas: 0,
      simuladoresGratisConsumidos: 0,
      creadoEn: ahora,
    });

    const estado = await suscripcionesService.obtenerMiSuscripcion('usr-2');
    expect(suscripcionesDb[0].estado).toBe('VENCIDA'); // Persistido en BD
    expect(estado.estado).toBe('VENCIDA');
    expect(estado.tieneSuscripcionActiva).toBe(false);
    expect(estado.puedeRenovar).toBe(true);
    expect(estado.recomendacionRenovacion).toContain('ha finalizado');

    // Práctica y simulador bloqueados por el servidor con 403 SUSCRIPCION_VENCIDA
    await expect(
      suscripcionesService.verificarAccesoEstudiante('usr-2', false),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      suscripcionesService.verificarAccesoEstudiante('usr-2', true),
    ).rejects.toThrow(ForbiddenException);
  });

  it('3. Plan Mensual Pro faltando 4 días: avisa renovación Y recomienda subir a un plan más avanzado', async () => {
    const ahora = new Date();
    suscripcionesDb.push({
      id: 'sub-pro-4d',
      usuarioId: 'usr-3',
      planId: 2, // Mensual Pro $14.99
      estado: 'ACTIVA',
      iniciaEn: new Date(ahora.getTime() - 26 * 24 * 60 * 60 * 1000),
      expiraEn: new Date(ahora.getTime() + 4 * 24 * 60 * 60 * 1000 + 3600_000), // 4 días restantes
      preguntasGratisConsumidas: 0,
      simuladoresGratisConsumidos: 0,
      creadoEn: ahora,
    });

    const estado = await suscripcionesService.obtenerMiSuscripcion('usr-3');
    expect(estado.estado).toBe('ACTIVA');
    expect(estado.esVigente).toBe(true);
    expect(estado.diasRestantes).toBe(4);
    expect(estado.mostrarAvisoRenovacion5Dias).toBe(true);
    expect(estado.tienePlanMasAvanzado).toBe(true);
    expect(estado.recomendacionRenovacion).toContain('plan más avanzado');
  });

  it('4. Plan más avanzado (Pase CACES Trimestral $34.99) faltando 4 días: SOLO recomienda renovar, NO ofrece uno más avanzado', async () => {
    const ahora = new Date();
    suscripcionesDb.push({
      id: 'sub-tri-4d',
      usuarioId: 'usr-4',
      planId: 3, // Trimestral $34.99 (el más alto)
      estado: 'ACTIVA',
      iniciaEn: new Date(ahora.getTime() - 86 * 24 * 60 * 60 * 1000),
      expiraEn: new Date(ahora.getTime() + 4 * 24 * 60 * 60 * 1000 + 3600_000), // 4 días restantes
      preguntasGratisConsumidas: 0,
      simuladoresGratisConsumidos: 0,
      creadoEn: ahora,
    });

    const estado = await suscripcionesService.obtenerMiSuscripcion('usr-4');
    expect(estado.estado).toBe('ACTIVA');
    expect(estado.diasRestantes).toBe(4);
    expect(estado.mostrarAvisoRenovacion5Dias).toBe(true);
    expect(estado.tienePlanMasAvanzado).toBe(false);
    expect(estado.recomendacionRenovacion).toContain('renovar tu plan');
    expect(estado.recomendacionRenovacion).not.toContain('plan más avanzado');
  });

  it('5. Renovación anticipada del mismo plan (faltando 4 días): suma los 30 días nuevos desde expiraEn actual sin perder los 4 días restantes', async () => {
    const ahora = new Date();
    const expiraActual = new Date(ahora.getTime() + 4 * 24 * 60 * 60 * 1000);

    suscripcionesDb.push(
      {
        id: 'sub-pro-actual',
        usuarioId: 'usr-5',
        planId: 2,
        estado: 'ACTIVA',
        iniciaEn: new Date(ahora.getTime() - 26 * 24 * 60 * 60 * 1000),
        expiraEn: expiraActual,
        creadoEn: ahora,
      },
      {
        id: 'sub-pro-renovacion',
        usuarioId: 'usr-5',
        planId: 2, // Mismo plan Mensual Pro
        estado: 'PENDIENTE_PAGO',
        iniciaEn: ahora,
        expiraEn: ahora,
        creadoEn: ahora,
      },
    );

    transaccionesDb.push({
      id: 'tx-renov-1',
      suscripcionUsuarioId: 'sub-pro-renovacion',
      usuarioPagadorId: 'usr-5',
      montoDolares: 14.99,
      estado: 'PENDIENTE_VERIFICACION',
    });

    const res = await adminService.aprobarPago('tx-renov-1', 'admin-tesoreria-1');
    expect(res.estado).toBe('APROBADA');

    // La suscripción previa queda cerrada (VENCIDA) y la nueva queda ACTIVA con 34 días (4 restantes + 30 nuevos)
    const previa = suscripcionesDb.find((s) => s.id === 'sub-pro-actual');
    const renovada = suscripcionesDb.find((s) => s.id === 'sub-pro-renovacion');
    expect(previa.estado).toBe('VENCIDA');
    expect(renovada.estado).toBe('ACTIVA');

    const diasTotales = Math.round(
      (renovada.expiraEn.getTime() - ahora.getTime()) / (1000 * 60 * 60 * 24),
    );
    expect(diasTotales).toBe(34);
  });
});
