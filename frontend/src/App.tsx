import React, { useEffect, useMemo, useRef, useState } from 'react';

type Step = 'new' | 'record' | 'processing' | 'result';

type JobStatus = 'queued' | 'processing' | 'done' | 'error';

type JobResponse = {
  job_id: string;
  status: JobStatus;
  queue_position?: number;
  error?: string;
};

type JobResult = {
  transcript: string;
  prontuario: string;
  whatsapp_summary: string;
  meta: {
    petName: string;
    species: string;
    weight?: string;
    tutorConsent: boolean;
  };
};

const API_URL = import.meta.env.VITE_API_URL || '';
const API_KEY = import.meta.env.VITE_API_KEY || '';

const formatTime = (seconds: number) => {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
};

const getSupportedMimeType = () => {
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/aac',
  ];

  return candidates.find((type) => MediaRecorder.isTypeSupported(type));
};

const App: React.FC = () => {
  const [step, setStep] = useState<Step>('new');
  const [petName, setPetName] = useState('');
  const [species, setSpecies] = useState('cão');
  const [weight, setWeight] = useState('');
  const [tutorConsent, setTutorConsent] = useState(false);

  const [isRecording, setIsRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);

  const [jobId, setJobId] = useState<string | null>(null);
  const [jobStatus, setJobStatus] = useState<JobStatus>('queued');
  const [queuePosition, setQueuePosition] = useState<number | null>(null);
  const [jobError, setJobError] = useState<string | null>(null);
  const [jobResult, setJobResult] = useState<JobResult | null>(null);
  const [isUploading, setIsUploading] = useState(false);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number | null>(null);

  const canContinue = useMemo(() => petName.trim() && tutorConsent, [petName, tutorConsent]);

  useEffect(() => {
    return () => {
      if (audioUrl) {
        URL.revokeObjectURL(audioUrl);
      }
    };
  }, [audioUrl]);

  useEffect(() => {
    if (step !== 'processing' || !jobId) return;

    const interval = window.setInterval(async () => {
      try {
        const response = await fetch(`${API_URL}/v1/jobs/${jobId}`, {
          headers: {
            'X-API-Key': API_KEY,
          },
        });

        if (!response.ok) {
          throw new Error('Falha ao consultar status');
        }

        const data: JobResponse = await response.json();
        setJobStatus(data.status);
        setQueuePosition(data.queue_position ?? null);
        setJobError(data.error ?? null);

        if (data.status === 'done') {
          const resultResponse = await fetch(`${API_URL}/v1/jobs/${jobId}/result`, {
            headers: {
              'X-API-Key': API_KEY,
            },
          });

          if (resultResponse.ok) {
            const resultData: JobResult = await resultResponse.json();
            setJobResult(resultData);
            setStep('result');
          }
        }

        if (data.status === 'error') {
          setJobError(data.error ?? 'Erro ao processar o áudio');
        }
      } catch (error) {
        setJobError('Não foi possível atualizar o status');
      }
    }, 2000);

    return () => window.clearInterval(interval);
  }, [step, jobId]);

  const startTimer = () => {
    setElapsed(0);
    timerRef.current = window.setInterval(() => {
      setElapsed((prev) => prev + 1);
    }, 1000);
  };

  const stopTimer = () => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };

  const handleStartRecording = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const mimeType = getSupportedMimeType();
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      recorderRef.current = recorder;
      chunksRef.current = [];

      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      recorder.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        setAudioBlob(blob);
        const url = URL.createObjectURL(blob);
        setAudioUrl(url);
      };

      recorder.start();
      setIsRecording(true);
      startTimer();
    } catch (error) {
      alert('Não foi possível acessar o microfone.');
    }
  };

  const handleStopRecording = () => {
    recorderRef.current?.stop();
    streamRef.current?.getTracks().forEach((track) => track.stop());
    recorderRef.current = null;
    streamRef.current = null;
    setIsRecording(false);
    stopTimer();
  };

  const handleUpload = async () => {
    if (!audioBlob) return;

    const meta = {
      petName,
      species,
      weight: weight.trim() ? weight.trim() : undefined,
      tutorConsent,
    };

    const extension = audioBlob.type.includes('mp4') ? 'mp4' : 'webm';
    const file = new File([audioBlob], `consulta.${extension}`, { type: audioBlob.type });
    const formData = new FormData();
    formData.append('audio', file);
    formData.append('meta', JSON.stringify(meta));

    setIsUploading(true);
    setJobError(null);

    try {
      const response = await fetch(`${API_URL}/v1/jobs`, {
        method: 'POST',
        headers: {
          'X-API-Key': API_KEY,
        },
        body: formData,
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(errorText || 'Falha no envio');
      }

      const data: JobResponse = await response.json();
      setJobId(data.job_id);
      setJobStatus(data.status);
      setStep('processing');
    } catch (error) {
      setJobError('Não foi possível enviar o áudio');
    } finally {
      setIsUploading(false);
    }
  };

  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      alert('Copiado!');
    } catch (error) {
      alert('Não foi possível copiar.');
    }
  };

  const handleReset = () => {
    setStep('new');
    setPetName('');
    setSpecies('cão');
    setWeight('');
    setTutorConsent(false);
    setAudioBlob(null);
    setAudioUrl(null);
    setJobId(null);
    setJobResult(null);
    setJobError(null);
    setQueuePosition(null);
  };

  return (
    <div className="app">
      <header className="app__header">
        <h1>Vet Prontuário MVP</h1>
        <p>Registre a consulta e envie o áudio para processamento.</p>
      </header>

      {step === 'new' && (
        <section className="card">
          <h2>Nova consulta</h2>
          <label>
            Nome do pet
            <input
              type="text"
              value={petName}
              onChange={(event) => setPetName(event.target.value)}
              placeholder="Ex: Thor"
            />
          </label>
          <label>
            Espécie
            <select value={species} onChange={(event) => setSpecies(event.target.value)}>
              <option value="cão">Cão</option>
              <option value="gato">Gato</option>
              <option value="outro">Outro</option>
            </select>
          </label>
          <label>
            Peso (opcional)
            <input
              type="text"
              value={weight}
              onChange={(event) => setWeight(event.target.value)}
              placeholder="Ex: 12 kg"
            />
          </label>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={tutorConsent}
              onChange={(event) => setTutorConsent(event.target.checked)}
            />
            O tutor autorizou o uso do áudio.
          </label>
          <button className="primary" onClick={() => setStep('record')} disabled={!canContinue}>
            Continuar
          </button>
        </section>
      )}

      {step === 'record' && (
        <section className="card">
          <h2>Gravar</h2>
          <div className="timer">{formatTime(elapsed)}</div>
          <div className="button-row">
            {!isRecording ? (
              <button className="primary" onClick={handleStartRecording}>
                Iniciar
              </button>
            ) : (
              <button className="danger" onClick={handleStopRecording}>
                Parar
              </button>
            )}
          </div>
          {audioUrl && (
            <div className="audio-preview">
              <audio controls src={audioUrl} />
            </div>
          )}
          <button
            className="primary"
            onClick={handleUpload}
            disabled={!audioBlob || isUploading}
          >
            {isUploading ? 'Enviando...' : 'Enviar'}
          </button>
          <button className="secondary" onClick={handleReset}>
            Nova consulta
          </button>
        </section>
      )}

      {step === 'processing' && (
        <section className="card">
          <h2>Processando</h2>
          <p>Status: <strong>{jobStatus}</strong></p>
          {queuePosition !== null && jobStatus === 'queued' && (
            <p>Posição na fila: {queuePosition}</p>
          )}
          {jobError && <p className="error">{jobError}</p>}
          <p>Aguardando transcrição e geração do prontuário.</p>
        </section>
      )}

      {step === 'result' && jobResult && (
        <section className="card">
          <h2>Resultado</h2>
          <div className="result-block">
            <h3>Transcrição</h3>
            <p>{jobResult.transcript}</p>
          </div>
          <div className="result-block">
            <h3>Prontuário estruturado</h3>
            <pre>{jobResult.prontuario}</pre>
          </div>
          <div className="result-block">
            <h3>Resumo para WhatsApp</h3>
            <p>{jobResult.whatsapp_summary}</p>
          </div>
          <div className="button-row">
            <button className="secondary" onClick={() => handleCopy(jobResult.prontuario)}>
              Copiar prontuário
            </button>
            <button className="secondary" onClick={() => handleCopy(jobResult.whatsapp_summary)}>
              Copiar resumo
            </button>
            <a
              className="primary"
              href={`https://wa.me/?text=${encodeURIComponent(jobResult.whatsapp_summary)}`}
              target="_blank"
              rel="noreferrer"
            >
              Abrir WhatsApp
            </a>
          </div>
          <button className="secondary" onClick={handleReset}>
            Nova consulta
          </button>
        </section>
      )}

      <footer className="app__footer">
        <p>Backend: {API_URL || 'configure no .env'}</p>
      </footer>
    </div>
  );
};

export default App;
