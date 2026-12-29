import 'reflect-metadata';
import { Controller, Get, Module, Res } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { Request, Response } from 'express';
import { AuthModule } from './backend/auth';
import { TenderModule } from './backend/tenders';

@Controller()
class Frontend {
  @Get(['/', '/buyer', '/buyer/*path', '/supplier', '/supplier/*path'])
  root(@Res() response: Response) {
    response.sendFile('index.html', { root: process.cwd() });
  }

  @Get('assets/app.js')
  javascript(@Res() response: Response) { response.sendFile('dist/app.js', { root: process.cwd() }); }
}

@Module({ imports: [AuthModule, TenderModule], controllers: [Frontend] })
class AppModule {}

async function start() {
  const app = await NestFactory.create(AppModule);
  app.enableShutdownHooks();
  app.use((request: Request, response: Response, next: () => void) => {
    response.setHeader('Cache-Control', 'no-store');
    if (request.method === 'POST' && !request.is('application/json')) {
      response.status(415).json({ message: 'Ожидается JSON.' });
      return;
    }
    next();
  });
  await app.listen(Number(process.env.TENDER_PORT ?? 3000), '127.0.0.1');
}

void start();
