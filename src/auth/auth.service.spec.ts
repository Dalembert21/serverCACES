import {
  BadRequestException,
  ConflictException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import { RolNombre } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { OAuth2Client } from 'google-auth-library';
import { PrismaService } from '../database/prisma.service.js';
import { AuthService } from './auth.service.js';

describe('AuthService', () => {
  let service: AuthService;
  let prisma: any;
  let jwtService: any;
  let configService: any;

  beforeEach(async () => {
    prisma = {
      usuario: {
        findUnique: jest.fn(),
        findFirst: jest.fn((args) => prisma.usuario.findUnique(args)),
        create: jest.fn(),
        update: jest.fn(),
      },
      rol: {
        findUnique: jest.fn(),
      },
      usuarioRol: {
        create: jest.fn(),
      },
      suscripcionUsuario: {
        create: jest.fn(),
      },
      sesionAutenticacion: {
        create: jest.fn(),
        findFirst: jest.fn(),
        updateMany: jest.fn(),
      },
      programaAcademico: {
        findFirst: jest.fn().mockResolvedValue({ id: 1, nombre: 'Medicina' }),
      },
      planSuscripcion: {
        findFirst: jest.fn().mockResolvedValue({
          id: 1,
          nombre: 'Acceso Gratuito',
          precioDolares: 0,
          duracionDiasVigencia: 3,
          activo: true,
        }),
      },
      $transaction: jest.fn((callback) => callback(prisma)),
    };

    jwtService = {
      sign: jest.fn().mockReturnValue('mock-jwt-token'),
      verify: jest.fn(),
    };

    configService = {
      get: jest.fn((key: string, defaultValue?: any) => {
        const config: Record<string, any> = {
          'auth.jwtSecret': 'super_secret_test_key_32_characters_minimum',
          'auth.jwtExpiresIn': '1d',
          'auth.jwtRefreshSecret':
            'super_refresh_test_key_32_characters_minimum',
          'auth.jwtRefreshExpiresIn': '7d',
          'auth.googleClientId': 'mock-google-client-id.apps.googleusercontent.com',
        };
        return config[key] ?? defaultValue;
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: PrismaService, useValue: prisma },
        { provide: JwtService, useValue: jwtService },
        { provide: ConfigService, useValue: configService },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
  });

  it('debe estar definido', () => {
    expect(service).toBeDefined();
  });

  describe('registrar', () => {
    it('debe lanzar ConflictException si el correo ya existe', async () => {
      prisma.usuario.findUnique.mockResolvedValue({
        id: '1',
        correo: 'test@caces.ec',
      });

      await expect(
        service.registrar({
          correo: 'test@caces.ec',
          contrasena: 'Password123!',
          cedula: '1710034065',
          nombre: 'Estudiante',
          apellido: 'Prueba',
          programaInicialId: 'prog-medicina',
          planInicialId: '1',
        }),
      ).rejects.toThrow(ConflictException);
    });

    it('debe rechazar registro si faltan cédula, nombre, apellido o programa académico', async () => {
      await expect(
        service.registrar({
          correo: 'incompleto@caces.ec',
          contrasena: 'Password123!',
          cedula: '',
          nombre: 'Carlos',
          apellido: 'Morales',
          programaInicialId: 'prog-medicina',
          planInicialId: '1',
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.registrar({
          correo: 'incompleto2@caces.ec',
          contrasena: 'Password123!',
          cedula: '1710034065',
          nombre: '',
          apellido: 'Morales',
          programaInicialId: 'prog-medicina',
          planInicialId: '1',
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.registrar({
          correo: 'incompleto3@caces.ec',
          contrasena: 'Password123!',
          cedula: '1710034065',
          nombre: 'Carlos',
          apellido: '',
          programaInicialId: 'prog-medicina',
          planInicialId: '1',
        }),
      ).rejects.toThrow(BadRequestException);

      prisma.usuario.findUnique.mockResolvedValueOnce(null);
      prisma.rol.findUnique.mockResolvedValueOnce({
        id: 'rol-1',
        nombre: RolNombre.ESTUDIANTE,
      });
      await expect(
        service.registrar({
          correo: 'sinprograma@caces.ec',
          contrasena: 'Password123!',
          cedula: '1710034065',
          nombre: 'Carlos',
          apellido: 'Morales',
          programaInicialId: '',
          planInicialId: '1',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('debe asignar automáticamente el Plan de Prueba gratuito (3 días) si no se envía planInicialId', async () => {
      prisma.usuario.findFirst.mockResolvedValueOnce(null);
      prisma.rol.findUnique.mockResolvedValueOnce({
        id: 'rol-1',
        nombre: RolNombre.ESTUDIANTE,
      });
      prisma.planSuscripcion.findFirst.mockResolvedValueOnce({
        id: 1,
        nombre: 'Acceso Gratuito',
        precioDolares: 0,
        duracionDiasVigencia: 3,
        activo: true,
      });
      prisma.usuario.create.mockResolvedValueOnce({
        id: 'usr-trial-auto',
        correo: 'sinplan@caces.ec',
        cedula: '1710034065',
        nombre: 'Carlos',
        apellido: 'Morales',
        nombreCompleto: 'Carlos Morales',
        programaActivoId: 1,
      });

      const res = await service.registrar({
        correo: 'sinplan@caces.ec',
        contrasena: 'Password123!',
        cedula: '1710034065',
        nombre: 'Carlos',
        apellido: 'Morales',
        programaInicialId: 'prog-medicina',
      });

      expect(res.requiereValidacionPago).toBe(false);
      expect(res.planSeleccionado?.precioDolares).toBe(0);
      expect(res.usuario.estadoPlan).toBe('ACTIVA');
    });

    it('debe crear suscripción PENDIENTE_PAGO y requiereValidacionPago=true si selecciona un plan pago', async () => {
      prisma.usuario.findUnique.mockResolvedValueOnce(null);
      prisma.rol.findUnique.mockResolvedValueOnce({
        id: 'rol-1',
        nombre: RolNombre.ESTUDIANTE,
      });
      prisma.planSuscripcion.findFirst.mockResolvedValueOnce({
        id: 2,
        nombre: 'Suscripción Mensual Pro',
        precioDolares: 14.99,
        duracionDiasVigencia: 30,
        activo: true,
      });
      prisma.usuario.create.mockResolvedValueOnce({
        id: 'usr-pro-1',
        correo: 'pro@caces.ec',
        cedula: '1710034065',
        nombre: 'Ana',
        apellido: 'Vera',
        nombreCompleto: 'Ana Vera',
        programaActivoId: 1,
      });

      const resultado = await service.registrar({
        correo: 'pro@caces.ec',
        contrasena: 'Password123!',
        cedula: '1710034065',
        nombre: 'Ana',
        apellido: 'Vera',
        programaInicialId: 'prog-medicina',
        planInicialId: '2',
      });

      expect(resultado.requiereValidacionPago).toBe(true);
      expect(prisma.suscripcionUsuario.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            planId: 2,
            estado: 'PENDIENTE_PAGO',
          }),
        }),
      );
    });

    it('debe registrar un nuevo estudiante y generar tokens con clave segura', async () => {
      prisma.usuario.findUnique.mockResolvedValue(null);
      prisma.rol.findUnique.mockResolvedValue({
        id: 'rol-1',
        nombre: RolNombre.ESTUDIANTE,
      });
      prisma.usuario.create.mockResolvedValue({
        id: 'usr-123',
        correo: 'nuevo@caces.ec',
        cedula: '1710034065',
        nombre: 'Nuevo',
        apellido: 'Estudiante',
        nombreCompleto: 'Nuevo Estudiante',
        programaActivoId: 1,
      });

      const resultado = await service.registrar({
        correo: 'nuevo@caces.ec',
        contrasena: 'Password123!',
        cedula: '1710034065',
        nombre: 'Nuevo',
        apellido: 'Estudiante',
        programaInicialId: 'prog-medicina',
        planInicialId: '1',
      });

      expect(resultado).toHaveProperty('tokens');
      expect(resultado.usuario.correo).toBe('nuevo@caces.ec');
      expect(prisma.suscripcionUsuario.create).toHaveBeenCalled();
      expect(prisma.sesionAutenticacion.create).toHaveBeenCalled();
    });
  });

  describe('iniciarSesion', () => {
    it('debe lanzar UnauthorizedException si el usuario no existe', async () => {
      prisma.usuario.findUnique.mockResolvedValue(null);

      await expect(
        service.iniciarSesion({
          correo: 'noexiste@caces.ec',
          contrasena: 'Password123!',
        }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('debe lanzar UnauthorizedException si la contraseña no coincide', async () => {
      const hash = await bcrypt.hash('Correcta123!', 10);
      prisma.usuario.findUnique.mockResolvedValue({
        id: 'usr-1',
        correo: 'estudiante@caces.ec',
        contrasenaHash: hash,
        activo: true,
        roles: [{ rol: { nombre: RolNombre.ESTUDIANTE } }],
      });

      await expect(
        service.iniciarSesion({
          correo: 'estudiante@caces.ec',
          contrasena: 'Incorrecta123!',
        }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('debe autenticar con éxito si las credenciales son correctas', async () => {
      const password = 'PasswordSegura2026!';
      const hash = await bcrypt.hash(password, 10);
      prisma.usuario.findUnique.mockResolvedValue({
        id: 'usr-1',
        correo: 'estudiante@caces.ec',
        nombreCompleto: 'Estudiante Caces',
        contrasenaHash: hash,
        activo: true,
        roles: [{ rol: { nombre: RolNombre.ESTUDIANTE } }],
      });

      const resultado = await service.iniciarSesion({
        correo: 'estudiante@caces.ec',
        contrasena: password,
      });

      expect(resultado).toHaveProperty('tokens');
      expect(resultado.usuario.id).toBe('usr-1');
      expect(resultado.usuario.roles).toContain(RolNombre.ESTUDIANTE);
    });
  });

  describe('validaciones de coherencia y seguridad en registro', () => {
    it('debe rechazar registro con cédula repetitiva como 2222222222', async () => {
      await expect(
        service.registrar({
          correo: 'test@caces.ec',
          clave: 'Password123!',
          cedula: '2222222222',
          nombre: 'Carlos',
          apellido: 'Morales',
          programaInicialId: 'prog-medicina',
          planInicialId: '1',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('debe rechazar registro con nombre que solo contiene puntos ...', async () => {
      await expect(
        service.registrar({
          correo: 'test2@caces.ec',
          clave: 'Password123!',
          cedula: '1710034065',
          nombre: '...',
          apellido: 'Morales',
          programaInicialId: 'prog-medicina',
          planInicialId: '1',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('debe rechazar registro con contraseña compuesta únicamente por puntos ....... o ........', async () => {
      await expect(
        service.registrar({
          correo: 'test3@caces.ec',
          clave: '.......',
          cedula: '1710034065',
          nombre: 'Carlos',
          apellido: 'Morales',
          programaInicialId: 'prog-medicina',
          planInicialId: '1',
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.registrar({
          correo: 'test3b@caces.ec',
          clave: '........',
          cedula: '1710034065',
          nombre: 'Carlos',
          apellido: 'Morales',
          programaInicialId: 'prog-medicina',
          planInicialId: '1',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('debe rechazar registro con contraseña de asteriscos *******', async () => {
      await expect(
        service.registrar({
          correo: 'testasterisco@caces.ec',
          clave: '********',
          cedula: '1710034065',
          nombre: 'Carlos',
          apellido: 'Morales',
          programaInicialId: 'prog-medicina',
          planInicialId: '1',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('debe rechazar registro con contraseña de caracteres repetidos como aaaaaaaa o 11111111', async () => {
      await expect(
        service.registrar({
          correo: 'test4@caces.ec',
          clave: 'aaaaaaaa',
          cedula: '1710034065',
          nombre: 'Carlos',
          apellido: 'Morales',
          programaInicialId: 'prog-medicina',
          planInicialId: '1',
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.registrar({
          correo: 'test4b@caces.ec',
          clave: '11111111',
          cedula: '1710034065',
          nombre: 'Carlos',
          apellido: 'Morales',
          programaInicialId: 'prog-medicina',
          planInicialId: '1',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('debe rechazar registro si la contraseña no incluye letras (ej. solo números 12345678)', async () => {
      await expect(
        service.registrar({
          correo: 'test5@caces.ec',
          clave: '12345678',
          cedula: '1710034065',
          nombre: 'Carlos',
          apellido: 'Morales',
          programaInicialId: 'prog-medicina',
          planInicialId: '1',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('debe rechazar registro si la contraseña no incluye números (ej. solo letras abcdefgh)', async () => {
      await expect(
        service.registrar({
          correo: 'test6@caces.ec',
          clave: 'abcdefgh',
          cedula: '1710034065',
          nombre: 'Carlos',
          apellido: 'Morales',
          programaInicialId: 'prog-medicina',
          planInicialId: '1',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('debe rechazar registro si la contraseña tiene menos de 8 caracteres', async () => {
      await expect(
        service.registrar({
          correo: 'test7@caces.ec',
          clave: 'Clav1',
          cedula: '1710034065',
          nombre: 'Carlos',
          apellido: 'Morales',
          programaInicialId: 'prog-medicina',
          planInicialId: '1',
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('autenticarConGoogle', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('debe lanzar BadRequestException si no se envía token ni idToken', async () => {
      await expect(service.autenticarConGoogle({})).rejects.toThrow(
        BadRequestException,
      );
    });

    it('debe lanzar UnauthorizedException si el token de Google es inválido o expirado', async () => {
      jest
        .spyOn(OAuth2Client.prototype, 'verifyIdToken')
        .mockRejectedValue(new Error('Token expired'));

      await expect(
        service.autenticarConGoogle({ token: 'a.b.c' }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('debe lanzar UnauthorizedException si el payload de Google no tiene correo', async () => {
      jest
        .spyOn(OAuth2Client.prototype, 'verifyIdToken')
        .mockResolvedValue({
          getPayload: () => ({ sub: 'google-sub-123' }),
        } as any);

      await expect(
        service.autenticarConGoogle({ idToken: 'a.b.c' }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('debe devolver requiereRegistro: true y NO crear usuario si el correo de Google no está registrado', async () => {
      jest
        .spyOn(OAuth2Client.prototype, 'verifyIdToken')
        .mockResolvedValue({
          getPayload: () => ({
            sub: 'google-sub-nuevo',
            email: 'Nuevo.Google@gmail.com',
            given_name: 'María',
            family_name: 'López',
            name: 'María López',
          }),
        } as any);

      prisma.usuario.findFirst.mockResolvedValueOnce(null);

      const resultado: any = await service.autenticarConGoogle({ token: 'a.b.c' });

      expect(resultado.requiereRegistro).toBe(true);
      expect(resultado.correo).toBe('nuevo.google@gmail.com');
      expect(prisma.usuario.create).not.toHaveBeenCalled();
      expect(prisma.sesionAutenticacion.create).not.toHaveBeenCalled();
    });

    it('debe devolver requiereRegistro: true si el usuario de Google no tiene registro completo (sin cédula o carrera)', async () => {
      jest
        .spyOn(OAuth2Client.prototype, 'verifyIdToken')
        .mockResolvedValue({
          getPayload: () => ({
            sub: 'google-sub-incompleto',
            email: 'incompleto@gmail.com',
          }),
        } as any);

      prisma.usuario.findFirst.mockResolvedValueOnce({
        id: 'usr-incompleto-1',
        correo: 'incompleto@gmail.com',
        cedula: null,
        programaActivoId: null,
        activo: true,
        roles: [{ rol: { nombre: RolNombre.ESTUDIANTE } }],
      });

      const resultado: any = await service.autenticarConGoogle({ token: 'a.b.c' });

      expect(resultado.requiereRegistro).toBe(true);
      expect(resultado.correo).toBe('incompleto@gmail.com');
      expect(prisma.sesionAutenticacion.create).not.toHaveBeenCalled();
    });

    it('debe iniciar sesión y vincular googleId si el usuario ya existía con cuenta local', async () => {
      jest
        .spyOn(OAuth2Client.prototype, 'verifyIdToken')
        .mockResolvedValue({
          getPayload: () => ({
            sub: 'google-sub-existente',
            email: 'existente@caces.ec',
            given_name: 'Juan',
            family_name: 'Pérez',
            name: 'Juan Pérez',
          }),
        } as any);

      prisma.usuario.findFirst.mockResolvedValueOnce({
        id: 'usr-local-1',
        correo: 'existente@caces.ec',
        nombre: 'Juan',
        apellido: 'Pérez',
        nombreCompleto: 'Juan Pérez',
        cedula: '1710034065',
        programaActivoId: 1,
        googleId: null,
        proveedorAuth: 'local',
        activo: true,
        creadoEn: new Date('2026-10-20T05:00:00.000Z'),
        roles: [{ rol: { nombre: RolNombre.ESTUDIANTE } }],
      });

      prisma.usuario.update.mockResolvedValueOnce({
        id: 'usr-local-1',
        correo: 'existente@caces.ec',
        nombre: 'Juan',
        apellido: 'Pérez',
        nombreCompleto: 'Juan Pérez',
        cedula: '1710034065',
        programaActivoId: 1,
        googleId: 'google-sub-existente',
        proveedorAuth: 'google',
        activo: true,
        creadoEn: new Date('2026-10-20T05:00:00.000Z'),
        roles: [{ rol: { nombre: RolNombre.ESTUDIANTE } }],
      });

      const resultado = await service.autenticarConGoogle({
        idToken: 'a.b.c',
      });

      expect(prisma.usuario.create).not.toHaveBeenCalled();
      expect(prisma.usuario.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'usr-local-1' },
          data: expect.objectContaining({
            googleId: 'google-sub-existente',
            proveedorAuth: 'google',
          }),
        }),
      );
      expect(resultado.usuario.id).toBe('usr-local-1');
      expect(resultado.usuario.cedula).toBe('1710034065');
      expect(resultado).toHaveProperty('tokenAcceso');
    });

    it('debe lanzar UnauthorizedException si la cuenta del usuario está desactivada', async () => {
      jest
        .spyOn(OAuth2Client.prototype, 'verifyIdToken')
        .mockResolvedValue({
          getPayload: () => ({
            sub: 'google-sub-inactivo',
            email: 'inactivo@caces.ec',
            given_name: 'Ana',
            family_name: 'Torres',
          }),
        } as any);

      prisma.usuario.findFirst.mockResolvedValueOnce({
        id: 'usr-inactivo-1',
        correo: 'inactivo@caces.ec',
        googleId: 'google-sub-inactivo',
        proveedorAuth: 'google',
        activo: false,
        roles: [{ rol: { nombre: RolNombre.ESTUDIANTE } }],
      });

      await expect(
        service.autenticarConGoogle({ token: 'a.b.c' }),
      ).rejects.toThrow(UnauthorizedException);
    });
  });
});
