"use client";

import { ButtonLink } from "@/components/ui/button";
import { PersonalTastes } from "@/features/tastes/personal-tastes";

export default function PersonalTastesPage() {
  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-sm font-medium text-[#FF057F]">Conóceme un poquito más</p>
          <h1 className="mt-1 font-display text-4xl font-semibold text-wine-700">Mis gustos</h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-ink-500">
            Un espacio para conocerse mejor, guardar deseos y crear planes juntos.
          </p>
        </div>
        <ButtonLink href="/perfil" variant="secondary">Volver al perfil</ButtonLink>
      </div>
      <PersonalTastes />
    </div>
  );
}
