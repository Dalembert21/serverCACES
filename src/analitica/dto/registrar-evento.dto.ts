import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class RegistrarEventoDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  id?: string;

  @ApiProperty({
    enum: ['cta', 'navegacion', 'carrera', 'conversion', 'contacto'],
  })
  @IsIn(['cta', 'navegacion', 'carrera', 'conversion', 'contacto'])
  categoria!: 'cta' | 'navegacion' | 'carrera' | 'conversion' | 'contacto';

  @ApiProperty({ example: 'clic_whatsapp_asesoria' })
  @IsString()
  @MaxLength(160)
  accion!: string;

  @ApiPropertyOptional({ example: 'Medicina Humana' })
  @IsOptional()
  @IsString()
  @MaxLength(250)
  etiqueta?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  valor?: number;

  @ApiProperty({ example: '/' })
  @IsString()
  @MaxLength(500)
  ruta!: string;

  @ApiPropertyOptional({
    enum: ['prospecto_anonimo', 'estudiante', 'administrador'],
  })
  @IsOptional()
  @IsIn(['prospecto_anonimo', 'estudiante', 'administrador'])
  tipoUsuario?: 'prospecto_anonimo' | 'estudiante' | 'administrador';

  @ApiProperty({ example: 'sesion-uuid' })
  @IsString()
  @MaxLength(120)
  sesionId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  visitanteId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  fechaIso?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown>;
}
