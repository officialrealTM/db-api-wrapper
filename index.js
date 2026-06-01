import { createClient } from 'db-vendo-client';
import { profile as dbVendoProfile } from 'db-vendo-client/p/db/index.js';

const client = createClient(dbVendoProfile, 'mein-abfahrts-monitor');

const VON = '8010133'; // Jena-Göschwitz
const NACH = '8010101'; // Erfurt Hbf

async function zeigeVerbindungen() {
    try {
        console.log(`Verbindungen von Jena-Göschwitz nach Erfurt Hbf:\n`);

        const { journeys } = await client.journeys(VON, NACH, {
            results: 5,
            stopovers: false,
        });

        if (!journeys || journeys.length === 0) {
            console.log("Keine Verbindungen gefunden.");
            return;
        }

        journeys.forEach((journey, i) => {
            const legs = journey.legs;
            const abfahrt = new Date(legs[0].plannedDeparture).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
            const ankunft = new Date(legs[legs.length - 1].plannedArrival).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
            const umstiege = legs.length - 1;

            const zugNamen = legs
                .filter(l => l.line)
                .map(l => l.line.name)
                .join(' + ');

            const delayDep = legs[0].departureDelay;
            const delayArr = legs[legs.length - 1].arrivalDelay;
            const depText = delayDep > 0 ? ` (+${delayDep / 60} Min.)` : '';
            const arrText = delayArr > 0 ? ` (+${delayArr / 60} Min.)` : '';

            console.log(`${i + 1}. Ab ${abfahrt}${depText} → An ${ankunft}${arrText}  |  ${zugNamen || 'Fußweg'}  |  ${umstiege} Umstieg(e)`);
        });

    } catch (error) {
        console.error('Fehler beim Abrufen der Daten:', error);
    }
}

zeigeVerbindungen();