import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

export class ParametrosUtmDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  utmSource?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  utmMedium?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  utmCampaign?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  utmTerm?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  utmContent?: string;
}

export class RegistrarVisitaDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  id?: string;

  @ApiProperty({ example: '/planes' })
  @IsString()
  @MaxLength(500)
  ruta!: string;

  @ApiPropertyOptional({ example: 'Planes y Precios — AtuRitmo' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  titulo?: string;

  @ApiPropertyOptional({ example: 'Directo / Marcadores' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  referente?: string;

  @ApiPropertyOptional({ enum: ['escritorio', 'movil', 'tablet'] })
  @IsOptional()
  @IsIn(['escritorio', 'movil', 'tablet'])
  dispositivo?: 'escritorio' | 'movil' | 'tablet';

  @ApiPropertyOptional({
    enum: ['prospecto_anonimo', 'estudiante', 'administrador'],
  })
  @IsOptional()
  @IsIn(['prospecto_anonimo', 'estudiante', 'administrador'])
  tipoUsuario?: 'prospecto_anonimo' | 'estudiante' | 'administrador';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  usuarioId?: string;

  @ApiProperty({ example: 'sesion-uuid' })
  @IsString()
  @MaxLength(120)
  sesionId!: string;

  @ApiProperty({ example: 'visitante-uuid' })
  @IsString()
  @MaxLength(120)
  visitanteId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  esNuevoVisitante?: boolean;

  @ApiPropertyOptional({ type: ParametrosUtmDto })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => ParametrosUtmDto)
  origenCampana?: ParametrosUtmDto;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  fechaIso?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  duracionSegundos?: number;
}
