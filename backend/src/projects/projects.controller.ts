import { Body, Controller, Get, Param, Post, Query, StreamableFile } from '@nestjs/common';
import { ProjectsService } from './projects.service';
import { prepare } from './prompts';
import { release } from './books';
import { check } from './store';

@Controller('api/projects')
export class ProjectsController {
  constructor(private projects: ProjectsService) {}
  @Get() list() {
    return this.projects.list();
  }
  @Post() create(@Body() body: any) {
    return this.projects.create(body);
  }
  @Get(':id') read(@Param('id') id: string) {
    return this.projects.view(this.projects.store.read(id));
  }
  @Post(':id') command(@Param('id') id: string, @Body() body: any) {
    return this.projects.command(id, body);
  }
  @Post(':id/recover') recover(@Param('id') id: string) {
    return this.projects.view(this.projects.store.recover(id));
  }
  @Get(':id/prompt/:first') preview(@Param('id') id: string, @Param('first') first: string) {
    const p = this.projects.store.read(id);
    return { ...prepare(p, first), revision: p.revision };
  }
  @Get(':id/export/:format') async download(
    @Param('id') id: string,
    @Param('format') format: string,
    @Query('bilingual') bilingual: string,
    @Query('revision') revision: string
  ) {
    const p = this.projects.store.read(id);
    check(String(p.revision) === revision, 'Reload to export the latest revision');
    const data = await release(p, format, bilingual === 'true');
    return new StreamableFile(data, {
      type: format === 'epub' ? 'application/epub+zip' : 'application/octet-stream',
      disposition:
        'attachment; filename="' + id + '.' + (format === 'dubbing' ? 'dubbing.json' : format) + '"'
    });
  }
}
