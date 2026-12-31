import {AuthenticationComponent, registerAuthenticationStrategy} from '@loopback/authentication';
import {BootMixin} from '@loopback/boot';
import {ApplicationConfig} from '@loopback/core';
import {RestApplication, RestBindings} from '@loopback/rest';
import {RestExplorerBindings, RestExplorerComponent} from '@loopback/rest-explorer';
import path from 'path';
import {JwtAuthenticationStrategy} from './auth/jwt.strategy';
import {runMigrations} from './migrate';
import {DbService} from './services/db.service';
import {FeedbackService} from './services/feedback.service';
import {MaintenanceService} from './services/maintenance.service';
import {RoadReportsService} from './services/road-reports.service';
import {MapUpdateService} from './services/map-update.service';
import {NotificationsService} from './services/notifications.service';
import {OtpService} from './services/otp.service';
import {PlacesService} from './services/places.service';
import {createSmsProvider, SMS_PROVIDER} from './services/sms.service';
import {SyncService} from './services/sync.service';
import {TelegramService} from './services/telegram.service';
import {TokenService} from './services/token.service';
import {UserService} from './services/user.service';

export class SyriaOmApiApplication extends BootMixin(RestApplication) {
  constructor(options: ApplicationConfig = {}) {
    super(options);

    this.api({
      openapi: '3.0.0',
      info: {title: 'Syria Organic Maps API', version: '0.1.0'},
      paths: {},
    });

    // Bookmark lists are sent whole (PUT /me/lists): up to 10 MB of KML, with room for the JSON around it.
    this.bind(RestBindings.REQUEST_BODY_PARSER_OPTIONS).to({limit: '12mb'});

    this.component(RestExplorerComponent);
    this.configure(RestExplorerBindings.COMPONENT).to({path: '/explorer'});

    this.component(AuthenticationComponent);
    registerAuthenticationStrategy(this, JwtAuthenticationStrategy);

    this.service(DbService);
    this.service(TokenService);
    this.service(OtpService);
    this.service(UserService);
    this.service(SyncService);
    this.service(MaintenanceService);
    this.service(TelegramService);
    this.service(MapUpdateService);
    this.service(PlacesService);
    this.service(NotificationsService);
    this.service(FeedbackService);
    this.service(RoadReportsService);
    this.bind(SMS_PROVIDER).to(createSmsProvider());

    this.static('/admin', path.join(__dirname, '../../public/admin'));

    this.projectRoot = __dirname;
    this.bootOptions = {
      controllers: {dirs: ['controllers'], extensions: ['.controller.js'], nested: true},
    };

    this.onStop(async () => {
      const maintenance = await this.get<MaintenanceService>('services.MaintenanceService');
      maintenance.stopTimer();
      (await this.get<MapUpdateService>('services.MapUpdateService')).stopTimer();
      (await this.get<TelegramService>('services.TelegramService')).stop();
      const db = await this.get<DbService>('services.DbService');
      await db.close();
    });
  }

  async migrateAndSeed(): Promise<void> {
    const db = await this.get<DbService>('services.DbService');
    const applied = await runMigrations(db.pool);
    if (applied.length) console.log('Applied migrations:', applied.join(', '));
    const users = await this.get<UserService>('services.UserService');
    await users.seedAdmin();
    const maintenance = await this.get<MaintenanceService>('services.MaintenanceService');
    await maintenance.start();
    (await this.get<TelegramService>('services.TelegramService')).start();
    (await this.get<MapUpdateService>('services.MapUpdateService')).start();
  }
}
